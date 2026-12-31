use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use studio_work::work::history::History;
use uuid::Uuid;

struct Shelf(PathBuf);

impl Shelf {
    fn new() -> Self {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-{}", Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    // Each command starts with no in-memory session or cached project state.
    fn invoke(&self, request: Value) -> (bool, Value) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_studio-local"))
            .arg(&self.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(request.to_string().as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        let value =
            serde_json::from_slice(&output.stdout).unwrap_or_else(|e| panic!("{e}: {output:?}"));
        (output.status.success(), value)
    }

    fn call(&self, request: Value, success: bool) -> Value {
        let (ok, response) = self.invoke(request);
        assert_eq!(ok, success, "{response}");
        response
    }

    fn run(&self, request: Value) -> Value {
        self.call(request, true)
    }

    fn create(&self) -> Value {
        let project = self.run(json!({"action":"create","title":"末班车","market":"CN"}));
        assert_eq!(project["title"], "末班车");
        json!({"project": project["id"], "season":1, "episode":1})
    }

    fn read(&self, target: &Value) -> Value {
        self.run(json!({"action":"read","target":target}))
    }

    fn edit(&self, target: &Value, text: &str) -> Value {
        json!({"action":"save", "target":target, "operation":Uuid::new_v4(),
               "base":self.read(target)["revision"], "text":text})
    }
}

#[test]
fn story_revision_protects_the_original_conversation_and_new_pages() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let cast = json!({"project":id,"document":"characters"});
    let summary = json!({"project":id,"season":2,"document":"summary"});
    let source = json!({"project":id,"season":1,"document":"inspiration"});
    let brief = json!({"project":id,"season":1,"document":"brief"});
    for target in [&first, &cast, &source, &summary, &brief] {
        shelf.run(shelf.edit(target, "原文 17"));
    }
    let heads = || shelf.run(json!({"action":"manuscripts","project":id}));
    let listed = heads();
    assert_eq!(listed.as_array().unwrap().len(), 3);
    assert_eq!(listed[0]["target"], summary);
    let latest = || heads()[0]["operation"].clone();
    let row = |t: &Value| {
        json!({"operation":Uuid::new_v4(),"target":t,
        "base":shelf.read(t)["revision"],"replacement":{"text":"新稿 71"}})
    };
    let amend =
        |edits: Value| json!({"action":"revise","project":id,"basis":latest(),"edits":edits});
    for forbidden in [&source, &brief] {
        shelf.call(amend(json!([row(&cast), row(forbidden)])), false);
        assert_eq!(shelf.read(&cast)["text"], "原文 17");
    }
    let edits = json!([row(&cast), row(&summary), row(&first)]);
    shelf.call(json!({"action":"revise","project":id,"edits":edits}), false);
    let old = amend(edits.clone());
    shelf.run(shelf.edit(&json!({"project":id,"season":2,"episode":1}), "先到的新稿"));
    assert_eq!(shelf.call(old, false)["code"], "stale_inputs");
    let apply = amend(edits);
    let receipt = shelf.run(apply.clone());
    assert_eq!(shelf.run(apply), receipt);
    let mut undo = vec![];
    for t in [&cast, &summary, &first] {
        let page = shelf.read(t);
        assert_eq!(page["text"], "新稿 71");
        undo.push(json!({"operation":Uuid::new_v4(),"target":t,
            "base":page["revision"],"replacement":{"restore":1}}));
    }
    shelf.run(amend(json!(undo)));
    for t in [&cast, &summary, &first, &source, &brief] {
        assert_eq!(shelf.read(t)["text"], "原文 17");
    }
}

#[test]
fn story_map_saves_restores_and_travels_in_backup() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let map = json!({"project":id,"document":"map"});
    let empty = shelf.read(&map);
    assert_eq!(empty["status"], "empty");
    let first_text = "{\"format\":1,\"project\":\"旧\",\"entries\":[]}";
    let second_text = "{\"format\":1,\"project\":\"旧\",\"entries\":[{\"kind\":\"endpoint\"}]}";
    let saved = shelf.run(shelf.edit(&map, first_text));
    assert_eq!(saved["text"], first_text);
    shelf.run(shelf.edit(&map, second_text));
    let history = shelf.run(json!({"action":"history","target":map}));
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert!(shelf.run(json!({"action":"manuscripts","project":id}))
        .as_array().unwrap().is_empty());
    let restored = shelf.run(json!({"action":"restore","target":map,"from":1,
        "operation":Uuid::new_v4(),"base":shelf.read(&map)["revision"]}));
    assert_eq!(restored["text"], first_text);
    assert_eq!(restored["receipt"]["restored_from"], 1);
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"副本"}));
    let mut copied = map.clone();
    copied["project"] = copy["id"].clone();
    assert_eq!(shelf.read(&copied)["text"], first_text);
}

#[test]
fn backup_copy_rebinds_embedded_map_and_handoff_identity() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let old_id = id.as_str().unwrap().to_string();

    let ep1 = json!({"project":id,"season":1,"episode":1});
    let ep2 = json!({"project":id,"season":1,"episode":2});
    let world = json!({"project":id,"document":"world"});
    let map = json!({"project":id,"document":"map"});
    let handoff = json!({"project":id,"season":1,"document":"handoff"});

    let ep1_prose = format!("第1集手记提到旧作品编号 {old_id} 字样，普通散文正文逐字节保留。");
    let ep1_saved = shelf.run(shelf.edit(&ep1, &ep1_prose));
    let ep1_old_op = ep1_saved["receipt"]["operation"].as_str().unwrap().to_string();

    let ep2_text = "第2集正式正文：苏禾核对封存袋编号并交回票据。";
    let ep2_saved = shelf.run(shelf.edit(&ep2, ep2_text));
    let ep2_old_op = ep2_saved["receipt"]["operation"].as_str().unwrap().to_string();

    let world_text = "世界设定：公证处只认本人公开露面。";
    shelf.run(shelf.edit(&world, world_text));

    let map_v1 = json!({
        "format":1,
        "project":old_id,
        "entries":[{
            "id":"premise-core",
            "project":old_id,
            "layer":"premise",
            "kind":"core",
            "body":"主角必须当众交出封存袋",
            "position":null,
            "status":"adopted",
            "source":{"kind":"save","operation":ep1_old_op},
            "revision":1,
            "dependencies":[{"target":{"project":old_id,"season":1,"episode":1},"revision":{"project":old_id,"number":1}}]
        }]
    })
    .to_string();
    let map_save1 = shelf.run(shelf.edit(&map, &map_v1));
    let map_old_op1 = map_save1["receipt"]["operation"].as_str().unwrap().to_string();

    let map_v2 = json!({
        "format":1,
        "project":old_id,
        "entries":[{
            "id":"premise-core",
            "project":old_id,
            "layer":"premise",
            "kind":"core",
            "body":"主角改在听证会现场交出封存袋",
            "position":null,
            "status":"adopted",
            "source":{"kind":"save","operation":map_old_op1},
            "revision":2,
            "dependencies":[{"target":{"project":old_id,"document":"world"},"revision":{"project":old_id,"number":1}}]
        }]
    })
    .to_string();
    shelf.run(shelf.edit(&map, &map_v2));
    let map_restored = shelf.run(json!({"action":"restore","target":map,"from":1,
        "operation":Uuid::new_v4(),"base":shelf.read(&map)["revision"]}));
    assert_eq!(map_restored["text"], map_v1);
    assert_eq!(map_restored["receipt"]["restored_from"], 1);

    let handoff_text = json!({
        "format":2,
        "kind":"j192-handoff-ledger",
        "handoffs":[{
            "handoffId":Uuid::new_v4().to_string(),
            "project":old_id,
            "cardRefs":[{
                "kind":"page",
                "target":{"project":old_id,"document":"world"},
                "revision":{"project":old_id,"number":1}
            }]
        }],
        "reports":[{
            "reportId":Uuid::new_v4().to_string(),
            "target":{"project":old_id,"season":1,"episode":2},
            "receiptOperation":ep2_old_op,
            "savedRevision":1,
            "text":ep2_text,
            "status":"verified"
        }],
        "requests":[{
            "requestId":Uuid::new_v4().to_string(),
            "target":{"project":old_id,"season":1,"episode":3},
            "pinnedRef":{"target":{"project":old_id,"document":"world"},"revision":{"project":old_id,"number":1}}
        }]
    })
    .to_string();
    shelf.run(shelf.edit(&handoff, &handoff_text));

    let orig_map_text = shelf.read(&map)["text"].as_str().unwrap().to_string();
    let orig_handoff_text = shelf.read(&handoff)["text"].as_str().unwrap().to_string();
    let orig_ep1_text = shelf.read(&ep1)["text"].as_str().unwrap().to_string();
    let orig_ep2_text = shelf.read(&ep2)["text"].as_str().unwrap().to_string();

    let backup = shelf.run(json!({"action":"backup","project":id}));
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"内嵌身份副本"}));
    let copy_id = copy["id"].as_str().unwrap().to_string();
    assert_ne!(copy_id, old_id);

    let copy_map = json!({"project":copy["id"],"document":"map"});
    let copy_handoff = json!({"project":copy["id"],"season":1,"document":"handoff"});
    let copy_ep1 = json!({"project":copy["id"],"season":1,"episode":1});
    let copy_ep2 = json!({"project":copy["id"],"season":1,"episode":2});

    let copy_map_head = shelf.read(&copy_map);
    let copy_map_text = copy_map_head["text"].as_str().unwrap().to_string();
    assert!(!copy_map_text.contains(old_id.as_str()));
    assert!(!copy_map_text.contains(ep1_old_op.as_str()));
    assert!(!copy_map_text.contains(map_old_op1.as_str()));
    let cm: Value = serde_json::from_str(&copy_map_text).unwrap();
    assert_eq!(cm["project"], json!(copy_id));
    assert_eq!(cm["entries"][0]["project"], json!(copy_id));
    assert_eq!(cm["entries"][0]["dependencies"][0]["target"]["project"], json!(copy_id));
    assert_eq!(
        cm["entries"][0]["dependencies"][0]["revision"]["project"],
        json!(copy_id)
    );

    let copy_ep1_hist = shelf.run(json!({"action":"history","target":copy_ep1}));
    let copy_ep1_new_op = copy_ep1_hist[0]["operation"].as_str().unwrap().to_string();
    assert_ne!(copy_ep1_new_op, ep1_old_op);
    assert_eq!(cm["entries"][0]["source"]["operation"], json!(copy_ep1_new_op));
    let lookup_by_source = shelf.run(json!({"action":"lookup","target":copy_ep1,
        "operation":cm["entries"][0]["source"]["operation"]}));
    assert_eq!(lookup_by_source["status"], "saved");
    assert_eq!(lookup_by_source["text"], json!(ep1_prose));

    assert_eq!(copy_map_head["revision"]["number"], 3);
    assert_eq!(copy_map_head["receipt"]["restored_from"], 1);
    let copy_map_hist = shelf.run(json!({"action":"history","target":copy_map}));
    assert_eq!(copy_map_hist.as_array().unwrap().len(), 3);
    assert_eq!(copy_map_hist[2]["restored_from"], 1);
    let copy_map_v1_lookup = shelf.run(json!({"action":"lookup","target":copy_map,
        "operation":copy_map_hist[0]["operation"]}));
    let copy_map_restored_lookup = shelf.run(json!({"action":"lookup","target":copy_map,
        "operation":copy_map_hist[2]["operation"]}));
    assert_eq!(copy_map_restored_lookup["status"], "saved");
    assert_eq!(copy_map_restored_lookup["text"], copy_map_text);
    assert_eq!(copy_map_v1_lookup["text"], copy_map_text);
    let copy_map_v2_lookup = shelf.run(json!({"action":"lookup","target":copy_map,
        "operation":copy_map_hist[1]["operation"]}));
    let copy_restore_v2 = shelf.run(json!({"action":"restore","target":copy_map,"from":2,
        "operation":Uuid::new_v4(),"base":shelf.read(&copy_map)["revision"]}));
    assert_eq!(copy_restore_v2["receipt"]["restored_from"], 2);
    assert_eq!(copy_restore_v2["text"], copy_map_v2_lookup["text"]);

    let copy_handoff_read = shelf.read(&copy_handoff);
    let copy_handoff_text = copy_handoff_read["text"].as_str().unwrap().to_string();
    assert!(!copy_handoff_text.contains(old_id.as_str()));
    assert!(!copy_handoff_text.contains(ep2_old_op.as_str()));
    let ch: Value = serde_json::from_str(&copy_handoff_text).unwrap();
    assert_eq!(ch["handoffs"][0]["project"], json!(copy_id));
    assert_eq!(ch["handoffs"][0]["cardRefs"][0]["target"]["project"], json!(copy_id));
    assert_eq!(
        ch["handoffs"][0]["cardRefs"][0]["revision"]["project"],
        json!(copy_id)
    );
    assert_eq!(ch["reports"][0]["target"]["project"], json!(copy_id));
    assert_eq!(ch["requests"][0]["target"]["project"], json!(copy_id));
    assert_eq!(ch["requests"][0]["pinnedRef"]["target"]["project"], json!(copy_id));
    assert_eq!(ch["requests"][0]["pinnedRef"]["revision"]["project"], json!(copy_id));

    let new_receipt_op = ch["reports"][0]["receiptOperation"].as_str().unwrap().to_string();
    assert_ne!(new_receipt_op, ep2_old_op);
    let copy_lookup_new = shelf.run(json!({"action":"lookup","target":copy_ep2,"operation":new_receipt_op}));
    assert_eq!(copy_lookup_new["status"], "saved");
    assert_eq!(copy_lookup_new["text"], json!(ep2_text));

    let copy_lookup_old = shelf.call(json!({"action":"lookup","target":copy_ep2,"operation":ep2_old_op}), false);
    assert_eq!(copy_lookup_old["code"], "unknown");
    let copy_ep1_lookup_old = shelf.call(json!({"action":"lookup","target":copy_ep1,"operation":ep1_old_op}), false);
    assert_eq!(copy_ep1_lookup_old["code"], "unknown");

    assert_eq!(shelf.read(&map)["text"], json!(orig_map_text));
    assert_eq!(shelf.read(&handoff)["text"], json!(orig_handoff_text));
    assert_eq!(shelf.read(&ep1)["text"], json!(orig_ep1_text));
    assert_eq!(shelf.read(&ep2)["text"], json!(orig_ep2_text));
    assert_eq!(orig_ep2_text, ep2_text);
    assert_eq!(orig_ep1_text, ep1_prose);

    let orig_lookup_ep2 = shelf.run(json!({"action":"lookup","target":ep2,"operation":ep2_old_op}));
    assert_eq!(orig_lookup_ep2["text"], json!(ep2_text));
    let orig_lookup_map1 = shelf.run(json!({"action":"lookup","target":map,"operation":map_old_op1}));
    assert_eq!(orig_lookup_map1["text"], json!(map_v1));
}

#[test]
fn backup_copy_rebinds_writing_session_and_author_handoff_contract() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let old_project = first["project"].as_str().unwrap().to_owned();
    let episode = json!({"project":old_project,"season":1,"episode":50});
    let map = json!({"project":old_project,"document":"map"});
    let session_target = json!({"project":old_project,"season":1,"document":"writing_session"});
    let handoff_target = json!({"project":old_project,"season":1,"document":"author_handoff"});
    let map_operation = Uuid::new_v4();
    let session_operation = Uuid::new_v4();
    let pending_progress_operation = Uuid::new_v4();
    let handoff_operation = Uuid::new_v4();
    let session_id = Uuid::new_v4();
    let handoff_id = Uuid::new_v4();
    let session_text = json!({
        "format":1,"kind":"writing_session","sessionId":session_id,"sourceSessionId":null,
        "arcId":"arc-1","seasonRange":{"start":1,"end":50},
        "structureRefs":[{"target":{"project":old_project,"document":"map","entry":"arc-1"},"revision":{"number":1}}],
        "progressRef":null,"createdFormalRevision":{"number":1},
        "createdAt":"2026-12-31T00:00:00.000Z","creationOperation":session_operation,
        "status":"open","closedAt":null,"closeReason":null,"closingOperation":null,"lastConfirmedRevision":null,
        "progressPending":true,"pendingProgressRef":{"target":episode,"revision":{"project":old_project,"season":"s1","entry":"ep50","number":1}},
        "pendingProgressOperation":pending_progress_operation
    }).to_string();
    let mut handoff_value = json!({
        "format":1,"kind":"author_handoff","handoffId":handoff_id,"handoffRevision":1,
        "sourceSessionId":session_id,"fromArcId":"arc-1","toArcId":"arc-2",
        "sourceRefs":[{"target":{"project":old_project,"season":1,"episode":50},"revision":{"project":old_project,"season":"s1","entry":"ep50","number":1}}],
        "confirmedFacts":["门已锁"],"unresolvedItems":[],"downstreamConstraints":[],"commitments":[],"exclusions":[],
        "authorConfirmation":{"operation":handoff_operation,"sourceOperation":null,
            "confirmedAt":"2026-12-31T00:00:00.000Z","confirmedFormalRevision":{"project":old_project,"season":"s1","entry":"ep50","number":1},"contentSha256":""}
    });
    let digest_input = json!({
        "fromArcId":handoff_value["fromArcId"], "toArcId":handoff_value["toArcId"],
        "sourceRefs":handoff_value["sourceRefs"], "confirmedFacts":handoff_value["confirmedFacts"],
        "unresolvedItems":handoff_value["unresolvedItems"], "downstreamConstraints":handoff_value["downstreamConstraints"],
        "commitments":handoff_value["commitments"], "exclusions":handoff_value["exclusions"]
    });
    let digest = format!("{:x}", Sha256::digest(serde_jcs::to_vec(&digest_input).unwrap()));
    handoff_value["authorConfirmation"]["contentSha256"] = json!(digest);
    let handoff_text = handoff_value.to_string();
    shelf.run(json!({"action":"save","target":map,"operation":map_operation,
        "base":shelf.read(&map)["revision"],"text":"{\"format\":1,\"project\":\"old\",\"entries\":[]}"}));
    shelf.run(json!({"action":"save","target":episode,"operation":Uuid::new_v4(),
        "base":shelf.read(&episode)["revision"],"text":"篇末正式稿"}));
    shelf.run(json!({"action":"save","target":session_target,"operation":session_operation,
        "base":shelf.read(&session_target)["revision"],"text":session_text}));
    shelf.run(json!({"action":"save","target":handoff_target,"operation":handoff_operation,
        "base":shelf.read(&handoff_target)["revision"],"text":handoff_text}));

    let backup = shelf.run(json!({"action":"backup","project":old_project}));
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"篇章交接副本"}));
    let copy_project = copy["id"].as_str().unwrap();
    let mut copy_session_target = session_target.clone();
    copy_session_target["project"] = json!(copy_project);
    let copied_session: Value = serde_json::from_str(shelf.read(&copy_session_target)["text"].as_str().unwrap()).unwrap();
    assert_ne!(copied_session["sessionId"], json!(session_id));
    assert_ne!(copied_session["creationOperation"], json!(session_operation));
    assert_ne!(copied_session["pendingProgressOperation"], json!(pending_progress_operation));

    let mut copy_handoff_target = handoff_target.clone();
    copy_handoff_target["project"] = json!(copy_project);
    let copied_handoff: Value = serde_json::from_str(shelf.read(&copy_handoff_target)["text"].as_str().unwrap()).unwrap();
    assert_ne!(copied_handoff["authorConfirmation"]["operation"], json!(handoff_operation));
    assert_eq!(copied_handoff["authorConfirmation"]["sourceOperation"], json!(handoff_operation.to_string()));
    assert_eq!(copied_handoff["sourceRefs"][0]["target"]["project"], json!(copy_project));
    let digest_input = json!({
        "fromArcId":copied_handoff["fromArcId"], "toArcId":copied_handoff["toArcId"],
        "sourceRefs":copied_handoff["sourceRefs"], "confirmedFacts":copied_handoff["confirmedFacts"],
        "unresolvedItems":copied_handoff["unresolvedItems"],
        "downstreamConstraints":copied_handoff["downstreamConstraints"],
        "commitments":copied_handoff["commitments"], "exclusions":copied_handoff["exclusions"]
    });
    let digest = format!("{:x}", Sha256::digest(serde_jcs::to_vec(&digest_input).unwrap()));
    assert_eq!(copied_handoff["authorConfirmation"]["contentSha256"], json!(digest));

    let second_backup = shelf.run(json!({"action":"backup","project":copy_project}));
    let second_copy = shelf.run(json!({"action":"import_copy","backup":second_backup,"title":"篇章交接二次副本"}));
    let second_project = second_copy["id"].as_str().unwrap();
    let mut second_handoff_target = handoff_target.clone();
    second_handoff_target["project"] = json!(second_project);
    let copied_twice: Value = serde_json::from_str(
        shelf.read(&second_handoff_target)["text"].as_str().unwrap()).unwrap();
    assert_ne!(copied_twice["authorConfirmation"]["operation"],
        copied_handoff["authorConfirmation"]["operation"]);
    assert_eq!(copied_twice["authorConfirmation"]["sourceOperation"],
        copied_handoff["authorConfirmation"]["operation"]);
    let mut second_session_target = session_target.clone();
    second_session_target["project"] = json!(second_project);
    let copied_session_twice: Value = serde_json::from_str(
        shelf.read(&second_session_target)["text"].as_str().unwrap()).unwrap();
    assert_ne!(copied_session_twice["pendingProgressOperation"],
        copied_session["pendingProgressOperation"]);
}

#[test]
fn backup_rejects_metadata_by_target_when_kind_is_missing_or_wrong() {
    for body in [r#"{"foo":"bar"}"#, r#"{"kind":"author_handoff"}"#] {
        let shelf = Shelf::new();
        let project = shelf.create()["project"].clone();
        let target = json!({"project":project,"season":1,"document":"writing_session"});
        shelf.run(json!({"action":"save","target":target,"operation":Uuid::new_v4(),
            "base":shelf.read(&target)["revision"],"text":body}));
        let backup = shelf.run(json!({"action":"backup","project":project}));
        let index = embedded_identity_index(&backup, "writing_session");
        let tampered = rehashed_backup(&backup, index, body);
        assert_eq!(shelf.call(json!({"action":"import_copy","backup":tampered,"title":"非法副本"}), false)["code"], "backup");
        assert_eq!(shelf.run(json!({"action":"catalog"})).as_array().unwrap().len(), 1);
    }
}

#[test]
fn backup_rejects_incomplete_nested_writing_session_references() {
    for shallow_revision in [true, false] {
        let shelf = Shelf::new();
        let project = shelf.create()["project"].clone();
        let target = json!({"project":project,"season":1,"document":"writing_session"});
        let mut value = json!({
            "format":1,"kind":"writing_session","sessionId":Uuid::new_v4(),"sourceSessionId":null,
            "arcId":"arc-1","seasonRange":{"start":1,"end":10},
            "structureRefs":[{"target":{"project":project,"document":"map","entry":"arc-1"},"revision":{"number":1}}],
            "progressRef":null,"createdFormalRevision":{"number":1},
            "createdAt":"2026-12-31T00:00:00.000Z","creationOperation":Uuid::new_v4(),
            "status":"open","closedAt":null,"closeReason":null,"closingOperation":null,
            "lastConfirmedRevision":null,
        });
        if shallow_revision {
            value["lastConfirmedRevision"] = json!({"number":1});
        } else {
            value["structureRefs"][0]["target"]["entry"] = json!("");
        }
        shelf.run(json!({"action":"save","target":target,"operation":Uuid::new_v4(),
            "base":shelf.read(&target)["revision"],"text":value.to_string()}));
        let backup = shelf.run(json!({"action":"backup","project":project}));
        assert_eq!(shelf.call(json!({"action":"import_copy","backup":backup,"title":"嵌套引用非法副本"}), false)["code"], "backup");
        assert_eq!(shelf.run(json!({"action":"catalog"})).as_array().unwrap().len(), 1);
    }
}

#[test]
fn facts_and_identity_rebind_stay_consistent_across_backup_and_restore() {
    let shelf = Shelf::new();
    let created = shelf.create();
    let id = created["project"].as_str().unwrap().to_string();
    let id = id.as_str();
    let ep = json!({"project":id,"season":1,"episode":1});
    let map = json!({"project":id,"document":"map"});
    let facts = json!({"project":id,"document":"facts"});

    let ep_saved = shelf.run(shelf.edit(&ep, "第1集正文：蓝漆票号17。"));
    let ep_op = ep_saved["receipt"]["operation"].as_str().unwrap().to_string();
    let facts_text = "{\"format\":1,\"corrections\":[{\"season\":1,\"episode\":1,\"sourceKey\":\"abc\",\"decision\":\"corrected\",\"basis\":\"票号不是71\"}]}";
    shelf.run(shelf.edit(&facts, facts_text));

    // body 里的作者文字含引号和旧编号，绝不能被身份重绑误改；只有 source.operation 与 project 字段重绑。
    let map_text = json!({
        "format":1,
        "project":id,
        "entries":[{
            "id":"e1", "project":id, "layer":"premise", "kind":"core",
            "body":format!("原文提到操作编号 {ep_op}，这是作者写的文字。"),
            "position":null, "status":"adopted",
            "source":{"kind":"save","operation":ep_op},
            "revision":1, "dependencies":[]
        }]
    })
    .to_string();
    shelf.run(shelf.edit(&map, &map_text));

    let catalog = shelf.run(json!({"action":"catalog"}));
    let entries = catalog[0]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2, "facts 不得进入首页目录 entries：{entries:?}");
    assert!(entries.iter().all(|entry| entry["document"] != "facts"));
    assert!(entries.iter().any(|entry| entry["episode"] == 1));
    assert!(entries.iter().any(|entry| entry["document"] == "map"));
    assert_eq!(
        shelf.run(json!({"action":"manuscripts","project":id})).as_array().unwrap().len(),
        1
    );

    let backup = shelf.run(json!({"action":"backup","project":id}));
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"换机副本"}));
    let cid = copy["id"].as_str().unwrap();
    let copy_facts = json!({"project":cid,"document":"facts"});
    assert_eq!(shelf.read(&copy_facts)["text"], json!(facts_text));
    assert_eq!(shelf.read(&copy_facts)["revision"]["entry"], "facts");
    assert_eq!(shelf.read(&copy_facts)["revision"]["season"], "series");

    let copy_map_text = shelf.read(&json!({"project":cid,"document":"map"}))["text"]
        .as_str()
        .unwrap()
        .to_string();
    let parsed: Value = serde_json::from_str(&copy_map_text).unwrap();
    assert_eq!(parsed["project"], json!(cid));
    assert_eq!(parsed["entries"][0]["project"], json!(cid));
    let new_op = parsed["entries"][0]["source"]["operation"].as_str().unwrap().to_string();
    assert_ne!(new_op, ep_op);
    assert_eq!(
        parsed["entries"][0]["body"],
        json!(format!("原文提到操作编号 {ep_op}，这是作者写的文字。"))
    );
    let copy_lookup = shelf.run(json!({"action":"lookup","target":{"project":cid,"season":1,"episode":1},"operation":new_op}));
    assert_eq!(copy_lookup["text"], json!("第1集正文：蓝漆票号17。"));
}

#[test]
fn episode_plan_map_saves_restores_and_keeps_out_of_manuscripts() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let map = json!({"project":id,"document":"map"});
    let plan_text = r#"{"format":1,"project":"p","entries":[{"layer":"episode","kind":"episode","body":"{\"from\":\"第4集\",\"action\":\"姐姐交欠条\",\"result\":\"房东收下\",\"defer\":\"\",\"constraint\":\"\"}","position":{"season":1,"episode":5}},{"layer":"beat","kind":"beat","parent":"ep-6","body":"{\"content\":\"妹妹举起火柴，暂不烧毁\",\"audience\":\"观众看见欠条完好\",\"known\":\"妹妹只听铃\",\"choice\":\"妹妹选择先不烧\"}","position":{"season":1,"episode":6}}]}"#;
    let changed_text = r#"{"format":1,"project":"p","entries":[{"layer":"episode","kind":"episode","body":"{\"action\":\"作者改口\"}","position":{"season":1,"episode":6}}]}"#;
    let saved = shelf.run(shelf.edit(&map, plan_text));
    assert_eq!(saved["text"], plan_text);
    assert!(shelf.run(json!({"action":"manuscripts","project":id}))
        .as_array().unwrap().is_empty());
    shelf.run(shelf.edit(&map, changed_text));
    assert_eq!(shelf.run(json!({"action":"history","target":map}))
        .as_array().unwrap().len(), 2);
    let restored = shelf.run(json!({"action":"restore","target":map,"from":1,
        "operation":Uuid::new_v4(),"base":shelf.read(&map)["revision"]}));
    assert_eq!(restored["text"], plan_text);
    assert_eq!(restored["receipt"]["restored_from"], 1);
    assert!(shelf.run(json!({"action":"manuscripts","project":id}))
        .as_array().unwrap().is_empty());
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"集纲副本"}));
    let mut copied = map.clone();
    copied["project"] = copy["id"].clone();
    assert_eq!(shelf.read(&copied)["text"], plan_text);
}

#[test]
fn handoff_records_live_in_formal_shelf_without_entering_manuscripts_or_catalog() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let handoff1 = json!({"project":id,"season":1,"document":"handoff"});
    let handoff2 = json!({"project":id,"season":2,"document":"handoff"});
    let s1 = shelf.run(shelf.edit(&handoff1, "{\"handoffs\":[\"h1\"]}"));
    let s2 = shelf.run(shelf.edit(&handoff2, "{\"handoffs\":[\"h2\"]}"));
    assert_eq!(s1["revision"]["entry"], "handoff");
    assert_eq!(s1["revision"]["season"], "s1");
    assert_eq!(s2["revision"]["season"], "s2");

    let manuscripts = shelf.run(json!({"action":"manuscripts","project":id}));
    assert!(manuscripts.as_array().unwrap().is_empty());
    let catalog = shelf.run(json!({"action":"catalog"}));
    assert!(catalog[0]["entries"].as_array().unwrap().is_empty());

    let op = Uuid::new_v4();
    let lookup = shelf.run(json!({"action":"lookup","target":handoff1,"operation":s1["receipt"]["operation"]}));
    assert_eq!(lookup["text"], "{\"handoffs\":[\"h1\"]}");
    assert_eq!(lookup["status"], "saved");

    let mut edit = shelf.edit(&handoff1, "{\"handoffs\":[\"h1\",\"h1b\"]}");
    edit["operation"] = json!(op);
    shelf.run(edit);
    let revised = shelf.run(json!({"action":"lookup","target":handoff1,"operation":op}));
    assert_eq!(revised["revision"]["number"], 2);

    let bad_revise = json!({
        "action":"revise", "project":id,
        "edits":[{"target":handoff1,"operation":Uuid::new_v4(),"base":revised["revision"],"replacement":{"text":"x"}}]
    });
    assert_eq!(shelf.call(bad_revise, false)["code"], "different_entry");

    let blocked = json!({
        "action":"save", "target":first, "operation":Uuid::new_v4(),
        "base":shelf.read(&first)["revision"], "text":"引用旧交接页",
        "dependencies":[{"target":handoff1,"revision":s1["revision"]}]
    });
    assert_eq!(shelf.call(blocked, false)["code"], "stale_inputs");
}

#[test]
fn map_page_dependencies_lock_inside_shelf_and_references_roundtrip() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let map = json!({"project":id,"document":"map"});
    let map1 = shelf.run(shelf.edit(&map, "{\"format\":1,\"entries\":[]}"));
    let entry_ref = json!({
        "target":{"project":id,"season":1,"document":"map","entry":"ep9-entry"},
        "revision":{"project":id.to_string(),"season":"s1","entry":"ep9-entry","number":1,"meaning":"{}"}
    });
    let mut save_ep = shelf.edit(&first, "基于地图第 1 版正文");
    save_ep["dependencies"] = json!([{"target":map,"revision":map1["revision"]}]);
    save_ep["references"] = json!([entry_ref]);
    let saved_ep = shelf.run(save_ep);
    let looked_up = shelf.run(json!({"action":"lookup","target":first,"operation":saved_ep["receipt"]["operation"]}));
    assert_eq!(looked_up["receipt"]["references"][0]["target"]["entry"], "ep9-entry");
    assert_eq!(looked_up["receipt"]["references"][0]["revision"]["number"], 1);

    // Page-level lock: any map change (even an unrelated entry) advances map revision.
    let map2 = shelf.run(shelf.edit(&map, "{\"format\":1,\"entries\":[{\"id\":\"other\"}]}"));
    let mut ep2 = shelf.edit(&json!({"project":id,"season":1,"episode":2}), "基于旧地图版本");
    ep2["dependencies"] = json!([{"target":map,"revision":map1["revision"]}]);
    ep2["references"] = json!([entry_ref]);
    assert_eq!(shelf.call(ep2, false)["code"], "stale_inputs");

    let mut ep2_fresh = shelf.edit(&json!({"project":id,"season":1,"episode":2}), "基于新地图版本");
    ep2_fresh["dependencies"] = json!([{"target":map,"revision":map2["revision"]}]);
    shelf.run(ep2_fresh);
}

#[test]
fn independent_book_copy_keeps_seasons_history_and_not_the_conflict() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let second = json!({"project":id,"season":2,"episode":1});
    let cast = json!({"project":id,"document":"characters"});
    let premise = json!({"project":id,"season":1,"document":"summary"});
    let aside = shelf.edit(&first, "没有被采用的另一条路");
    let receipt = shelf.run(shelf.edit(&first, "第一季 17"));
    assert_eq!(shelf.call(aside, false)["code"], "edited");
    shelf.run(shelf.edit(&first, "第一季 71"));
    shelf.run(shelf.edit(&cast, "姐妹"));
    shelf.run(shelf.edit(&second, "雨停了。"));
    shelf.run(shelf.edit(&premise, "她没有告诉姐姐。"));
    shelf.run(json!({"action":"restore","target":first,"from":1,
        "operation":Uuid::new_v4(),"base":shelf.read(&first)["revision"]}));
    let backup = shelf.run(json!({"action":"backup","project":id}));
    assert!(!backup.to_string().contains("另一条路"));
    let info = shelf.run(json!({"action":"inspect_backup","backup":backup}));
    assert_eq!(info["versions"], 6);
    assert_eq!(info["episodes"], 2);
    assert_eq!(
        shelf
            .run(json!({"action":"list"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"末班车"}));
    assert_ne!(copy["id"], *id);
    let mut new_first = first.clone();
    new_first["project"] = copy["id"].clone();
    for old in [&first, &second, &cast, &premise] {
        let mut target = old.clone();
        target["project"] = copy["id"].clone();
        assert_eq!(shelf.read(&target)["text"], shelf.read(old)["text"]);
    }
    let history = shelf.run(json!({"action":"history","target":new_first}));
    assert_eq!(history[2]["restored_from"], 1);
    assert_ne!(history[0]["operation"], receipt["receipt"]["operation"]);
    let restored = shelf.run(json!({"action":"restore","target":new_first,"from":2,
        "operation":Uuid::new_v4(),"base":shelf.read(&new_first)["revision"]}));
    assert_eq!(restored["text"], "第一季 71");
    assert_eq!(shelf.read(&first)["text"], "第一季 17");
}

#[test]
fn no_partial_copy_or_backup_of_a_broken_version() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let saved = shelf.run(shelf.edit(&first, "以前"));
    shelf.run(shelf.edit(&first, "现在"));
    let output = json!({"action":"backup","project":id});
    let backup = shelf.run(output.clone());
    let mut corrupt = backup.clone();
    corrupt["data"]["texts"][0] = json!("外部篡改");
    shelf.call(json!({"action":"inspect_backup","backup":corrupt}), false);
    shelf.call(
        json!({"action":"import_copy","backup":corrupt,"title":"不应出现"}),
        false,
    );
    let mut changed = backup.clone();
    changed["data"]["format"] = json!(3);
    assert_eq!(
        shelf.call(json!({"action":"inspect_backup","backup":changed}), false)["code"],
        "format"
    );
    shelf.call(
        json!({"action":"import_copy","backup":backup,"title":" "}),
        false,
    );
    assert_eq!(
        shelf
            .run(json!({"action":"catalog"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let old = shelf
        .0
        .join(id.as_str().unwrap())
        .join("texts")
        .join(format!(
            "{}.md",
            saved["receipt"]["operation"].as_str().unwrap()
        ));
    fs::write(old, "只破坏旧版").unwrap();
    assert_eq!(shelf.call(output, false)["code"], "integrity");
    assert_eq!(shelf.read(&first)["text"], "现在");
}

fn embedded_identity_index(backup: &Value, document: &str) -> usize {
    backup["data"]["history"]["changes"]
        .as_array()
        .unwrap()
        .iter()
        .position(|change| change["target"]["document"].as_str() == Some(document))
        .unwrap()
}

// Rewrites one body and both digests so inspect accepts a backup whose embedded identity is broken.
fn rehashed_backup(backup: &Value, index: usize, broken: &str) -> Value {
    #[derive(Serialize, Deserialize)]
    struct Content {
        format: u32,
        history: History,
        texts: Vec<String>,
    }
    let mut data = backup["data"].clone();
    data["texts"][index] = json!(broken);
    data["history"]["changes"][index]["sha256"] =
        json!(format!("{:x}", Sha256::digest(broken.as_bytes())));
    let content: Content = serde_json::from_value(data).unwrap();
    let sha256 = format!("{:x}", Sha256::digest(serde_json::to_vec(&content).unwrap()));
    json!({"sha256": sha256, "data": content})
}

fn shelf_root_entries(shelf: &Shelf) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(&shelf.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn damaged_map_backup_with_matching_digest_is_rejected_before_creating_a_copy() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let old_id = id.as_str().unwrap().to_string();
    let map = json!({"project":id,"document":"map"});
    let map_text = json!({
        "format": 1,
        "project": old_id,
        "entries": [{
            "id": "premise-core",
            "project": old_id,
            "source": {"kind": "save", "operation": Uuid::new_v4()}
        }]
    })
    .to_string();
    shelf.run(shelf.edit(&map, &map_text));
    let backup = shelf.run(json!({"action":"backup","project":id}));

    let index = embedded_identity_index(&backup, "map");
    let broken = "{\"format\":1,\"project\":";
    let tampered = rehashed_backup(&backup, index, broken);
    assert_eq!(tampered["data"]["texts"][index], json!(broken));
    shelf.run(json!({"action":"inspect_backup","backup":tampered}));

    let catalog_before = shelf.run(json!({"action":"catalog"}));
    let root_before = shelf_root_entries(&shelf);
    let original_map = shelf.read(&map);

    let rejected = shelf.call(
        json!({"action":"import_copy","backup":tampered,"title":"不应出现的损坏地图副本"}),
        false,
    );
    assert_eq!(rejected["code"], "backup");
    assert_eq!(shelf.run(json!({"action":"catalog"})), catalog_before);
    assert_eq!(shelf_root_entries(&shelf), root_before);
    assert!(shelf_root_entries(&shelf)
        .iter()
        .all(|name| !name.starts_with(".creating-")));
    assert_eq!(shelf.read(&map), original_map);

    let copy = shelf.run(json!({"action":"import_copy","backup":backup,"title":"合法副本"}));
    let copy_id = copy["id"].as_str().unwrap();
    assert_ne!(copy_id, old_id.as_str());
    let copied_map = shelf.read(&json!({"project":copy["id"],"document":"map"}));
    assert_eq!(copied_map["status"], "saved");
    let copied_text = copied_map["text"].as_str().unwrap();
    assert!(copied_text.contains(copy_id));
    assert!(!copied_text.contains(old_id.as_str()));
}

#[test]
fn damaged_handoff_backup_with_matching_digest_is_rejected_before_creating_a_copy() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let old_id = id.as_str().unwrap().to_string();
    let handoff = json!({"project":id,"season":1,"document":"handoff"});
    let handoff_text = json!({
        "format": 2,
        "kind": "j192-handoff-ledger",
        "handoffs": [{
            "handoffId": Uuid::new_v4(),
            "project": old_id,
            "cardRefs": [{
                "kind": "page",
                "target": {"project": old_id, "document": "world"},
                "revision": {"project": old_id, "number": 1}
            }]
        }]
    })
    .to_string();
    shelf.run(shelf.edit(&handoff, &handoff_text));
    let backup = shelf.run(json!({"action":"backup","project":id}));

    let index = embedded_identity_index(&backup, "handoff");
    let broken = "[{\"project\":\"旧身份\",\"handoffs\":[]}]";
    let tampered = rehashed_backup(&backup, index, broken);
    assert_eq!(tampered["data"]["texts"][index], json!(broken));
    shelf.run(json!({"action":"inspect_backup","backup":tampered}));

    let catalog_before = shelf.run(json!({"action":"catalog"}));
    let root_before = shelf_root_entries(&shelf);
    let original_handoff = shelf.read(&handoff);

    let rejected = shelf.call(
        json!({"action":"import_copy","backup":tampered,"title":"不应出现的损坏交接副本"}),
        false,
    );
    assert_eq!(rejected["code"], "backup");
    assert_eq!(shelf.run(json!({"action":"catalog"})), catalog_before);
    assert_eq!(shelf_root_entries(&shelf), root_before);
    assert!(shelf_root_entries(&shelf)
        .iter()
        .all(|name| !name.starts_with(".creating-")));
    assert_eq!(shelf.read(&handoff), original_handoff);
}

#[test]
fn drafted_episodes_import_as_one_independent_first_season_and_open_the_next() {
    let shelf = Shelf::new();
    let old = shelf.create();
    let original = "原作留在原来的项目里。";
    shelf.run(shelf.edit(&old, original));
    let imported = shelf.run(json!({
        "action":"import_drafts",
        "title":"末班车",
        "market":"CN",
        "episodes":[
            {"episode":10,"text":"第十集：风起。\r\n尾行  "},
            {"episode":1,"text":"第一集：<b>票号 17</b> & \"引号\"\n\n"},
            {"episode":2,"text":"第二集：😀 表情与标点，保留空白  \n"}
        ]
    }));
    assert_eq!(imported["title"], "末班车");
    assert_eq!(imported["market"], "CN");
    assert_ne!(imported["id"], old["project"]);
    let id = imported["id"].clone();
    let books = shelf.run(json!({"action":"catalog"}));
    let books = books.as_array().unwrap();
    assert_eq!(books.len(), 2);
    let book = books.iter().find(|book| book["project"]["id"] == id).unwrap();
    let entries = book["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 3);
    let mut numbers: Vec<u64> = entries
        .iter()
        .map(|target| {
            assert_eq!(target["season"], 1);
            assert!(target.get("document").is_none());
            target["episode"].as_u64().unwrap()
        })
        .collect();
    numbers.sort();
    assert_eq!(numbers, vec![1, 2, 10]);

    let expected = [
        (1, "第一集：<b>票号 17</b> & \"引号\"\n\n"),
        (2, "第二集：😀 表情与标点，保留空白  \n"),
        (10, "第十集：风起。\r\n尾行  "),
    ];
    for (episode, text) in expected {
        let target = json!({"project":id,"season":1,"episode":episode});
        let page = shelf.read(&target);
        assert_eq!(page["status"], "saved");
        assert_eq!(page["revision"]["number"], 1);
        assert_eq!(page["text"], text);
        assert_eq!(page["receipt"]["base"], 0);
        assert!(page["receipt"]["restored_from"].is_null());
        assert_eq!(
            shelf.run(json!({"action":"history","target":target}))
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    assert_eq!(shelf.read(&old)["text"], original);
    assert_eq!(shelf.read(&old)["revision"]["number"], 1);

    let first = json!({"project":id,"season":1,"episode":1});
    let edited = shelf.run(shelf.edit(&first, "作者改过的第一集。"));
    assert_eq!(edited["revision"]["number"], 2);
    assert_eq!(shelf.read(&first)["text"], "作者改过的第一集。");
    let tail = json!({"project":id,"season":1,"episode":10});
    assert_eq!(shelf.read(&tail)["revision"]["number"], 1);
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let info = shelf.run(json!({"action":"inspect_backup","backup":backup}));
    assert_eq!(info["episodes"], 3);
    assert_eq!(info["versions"], 4);

    let next = json!({"project":id,"season":2,"episode":1});
    let mut draft = shelf.edit(&next, "第二季第一集承接风起。");
    draft["dependencies"] =
        json!([{"target":tail,"revision":shelf.read(&tail)["revision"],"season_end":true}]);
    let opened = shelf.run(draft);
    assert_eq!(opened["revision"]["number"], 1);
    assert_eq!(shelf.read(&next)["text"], "第二季第一集承接风起。");
}

#[test]
fn bad_draft_batches_are_rejected_whole_without_creating_a_project() {
    let shelf = Shelf::new();
    let existing = shelf.create();
    let batch = |episodes: Value| {
        json!({
            "action":"import_drafts","title":"不应出现","market":"NA","episodes":episodes
        })
    };
    for (episodes, code) in [
        (
            json!([{"episode":1,"text":"甲"},{"episode":1,"text":"乙"}]),
            "drafts",
        ),
        (json!([{"episode":0,"text":"零"}]), "drafts"),
        (json!([{"episode":4294967296u64,"text":"太大"}]), "drafts"),
        (json!([{"episode":1,"text":" \r\n\t"}]), "drafts"),
        (json!([]), "drafts"),
    ] {
        assert_eq!(shelf.call(batch(episodes), false)["code"], code);
    }
    let blank_title = shelf.call(
        json!({
            "action":"import_drafts","title":" ","market":"CN",
            "episodes":[{"episode":1,"text":"正文"}]
        }),
        false,
    );
    assert_eq!(blank_title["code"], "title");

    let mut smuggled = batch(json!([{"episode":1,"text":"正文"}]));
    smuggled["project"] = existing["project"].clone();
    assert_eq!(shelf.call(smuggled, false)["code"], "format");
    let mut path = batch(json!([{"episode":1,"text":"正文"}]));
    path["path"] = json!("../越界");
    assert_eq!(shelf.call(path, false)["code"], "format");
    let named = batch(json!([{"episode":1,"text":"正文","name":"1.txt"}]));
    assert_eq!(shelf.call(named, false)["code"], "format");

    let nul = shelf.call(
        batch(json!([
            {"episode":1,"text":"正常正文"},
            {"episode":2,"text":"S\u{0}o\u{0}u\u{0}t\u{0}h\u{0}"}
        ])),
        false,
    );
    assert_eq!(nul["code"], "drafts");
    assert!(nul["message"].as_str().unwrap().contains("NUL"));
    assert!(nul["message"].as_str().unwrap().contains("另存为 UTF-8"));

    let oversized = "a".repeat(4 * 1024 * 1024 + 1);
    let error = shelf.call(batch(json!([{"episode":1,"text":oversized}])), false);
    assert_eq!(error["code"], "drafts");
    assert!(error["message"].as_str().unwrap().contains("48,000"));
    let too_many: Vec<Value> = (1..=1001u64)
        .map(|episode| json!({"episode":episode,"text":"x"}))
        .collect();
    assert_eq!(shelf.call(batch(json!(too_many)), false)["code"], "drafts");
    let chunk = "风".repeat(48_000);
    let too_heavy: Vec<Value> = (1..=59u64)
        .map(|episode| json!({"episode":episode,"text":chunk.clone()}))
        .collect();
    let heavy = shelf.call(batch(json!(too_heavy)), false);
    assert_eq!(heavy["code"], "drafts");
    assert!(heavy["message"].as_str().unwrap().contains("8 MiB"));

    assert_eq!(
        shelf.run(json!({"action":"catalog"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let folders: Vec<String> = fs::read_dir(&shelf.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(
        folders,
        vec![existing["project"].as_str().unwrap().to_owned()]
    );
}

#[test]
fn draft_limit_boundary_keeps_one_episode_editable_and_rejects_overflow() {
    let shelf = Shelf::new();
    let exact = "😀".repeat(24_000);
    let imported = shelf.run(json!({
        "action":"import_drafts","title":"边界","market":"NA",
        "episodes":[{"episode":1,"text":exact}]
    }));
    let id = imported["id"].clone();
    let page = shelf.read(&json!({"project":id,"season":1,"episode":1}));
    assert_eq!(page["text"], exact.as_str());
    let over = shelf.call(
        json!({
            "action":"import_drafts","title":"过长","market":"NA",
            "episodes":[{"episode":1,"text":"a".repeat(48_001)}]
        }),
        false,
    );
    assert_eq!(over["code"], "drafts");
    assert!(over["message"].as_str().unwrap().contains("48,000"));
    assert_eq!(
        shelf.run(json!({"action":"catalog"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn two_hundred_anonymous_drafts_import_with_their_own_first_versions() {
    let shelf = Shelf::new();
    let episodes: Vec<Value> = (1..=200u64)
        .rev()
        .map(|episode| json!({"episode":episode,"text":format!("匿名第{episode}集\n正文😀 {episode}")}))
        .collect();
    let project = shelf.run(json!({
        "action":"import_drafts","title":"两百集样稿","market":"CN","episodes":episodes
    }));
    let id = project["id"].clone();
    let books = shelf.run(json!({"action":"catalog"}));
    let book = &books.as_array().unwrap()[0];
    assert_eq!(book["entries"].as_array().unwrap().len(), 200);
    let heads = shelf.run(json!({"action":"episodes","project":id}));
    let heads = heads.as_array().unwrap();
    assert_eq!(heads.len(), 200);
    let mut numbers: Vec<u64> = heads
        .iter()
        .map(|change| {
            assert_eq!(change["base"], 0);
            assert!(change["restored_from"].is_null());
            assert!(change["project_version"].is_u64());
            assert_eq!(change["target"]["season"], 1);
            change["target"]["episode"].as_u64().unwrap()
        })
        .collect();
    numbers.sort();
    assert_eq!(numbers, (1..=200).collect::<Vec<_>>());
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let info = shelf.run(json!({"action":"inspect_backup","backup":backup}));
    assert_eq!(info["episodes"], 200);
    assert_eq!(info["versions"], 200);
    for episode in [1u64, 200] {
        let page = shelf.read(&json!({"project":id,"season":1,"episode":episode}));
        assert_eq!(page["revision"]["number"], 1);
        assert_eq!(page["text"], format!("匿名第{episode}集\n正文😀 {episode}"));
    }
}

#[test]
fn polish_switches_all_or_nothing_and_restores_without_rewriting_history() {
    let shelf = Shelf::new();
    let a = shelf.create();
    let project = &a["project"];
    let b = json!({"project":project,"season":1,"episode":2});
    let one = shelf.run(shelf.edit(&a, "前文的 17 号。"));
    let two = shelf.run(shelf.edit(&b, "后来也是 17 号。"));
    let edit = |t: &Value, x: &Value, what: Value| {
        json!({
            "target":t, "operation":Uuid::new_v4(), "base":x["revision"], "replacement":what
        })
    };
    let revise = |rows: Value| json!({"action":"revise","project":project,"edits":rows});
    let change_a = edit(&a, &one, json!({"text":"前文的 71 号。"}));
    let stale_b = edit(&b, &two, json!({"text":"后来也是 71 号。"}));
    let manual = shelf.run(shelf.edit(&b, "作者保留的句子。后来是 17 号。"));
    let conflict = revise(json!([change_a, stale_b]));
    assert_eq!(shelf.call(conflict, false)["code"], "stale_inputs");
    assert_eq!(shelf.read(&a), one);
    assert_eq!(shelf.read(&b), manual);
    shelf.call(revise(json!([change_a, change_a])), false);
    let change_b = edit(
        &b,
        &manual,
        json!({"text":"作者保留的句子。后来是 71 号。"}),
    );
    let apply = revise(json!([change_a, change_b]));
    let out = shelf.run(apply.clone());
    assert_eq!(out, shelf.run(apply.clone()));
    let new_a = shelf.read(&a);
    let new_b = shelf.read(&b);
    assert_eq!(new_a["text"], "前文的 71 号。");
    assert_eq!(new_b["text"], "作者保留的句子。后来是 71 号。");
    let undo = revise(json!([
        edit(&a, &new_a, json!({"restore":1})),
        edit(&b, &new_b, json!({"restore":2}))
    ]));
    let back = shelf.run(undo.clone());
    assert_eq!(back, shelf.run(undo));
    assert_eq!(out, shelf.run(apply));
    assert_eq!(shelf.read(&a)["text"], one["text"]);
    assert_eq!(shelf.read(&b)["text"], manual["text"]);
    assert_eq!(shelf.read(&a)["revision"]["number"], 3);
    assert_eq!(shelf.read(&b)["revision"]["number"], 4);
}

#[test]
fn a_new_last_episode_invalidates_the_next_season_opening() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let next = json!({"project":id,"season":2,"document":"brief"});
    let request = |t: &Value| {
        let mut draft = shelf.edit(&next, "新季从暗房开始。");
        draft["dependencies"] =
            json!([{"target":t,"revision":shelf.read(t)["revision"],"season_end":true}]);
        draft
    };
    let empty = request(&first);
    let tail = json!({"project":id,"season":1,"episode":200});
    shelf.run(shelf.edit(&tail, "车票烧光了。"));
    assert_eq!(shelf.call(empty, false)["code"], "stale_inputs");
    let prior = request(&tail);
    shelf.run(shelf.edit(&first, "早年。"));
    shelf.run(prior);
    let confirmation = request(&tail);
    shelf.run(shelf.edit(
        &json!({"project":id,"season":1,"episode":201}),
        "快门响了。",
    ));
    assert_eq!(shelf.call(confirmation, false)["code"], "stale_inputs");
    assert_eq!(shelf.read(&next)["revision"]["number"], 1);
}

#[test]
fn memory_reads_only_current_published_episodes_in_the_same_project() {
    let shelf = Shelf::new();
    let a = shelf.create();
    let b = shelf.create();
    let stale = shelf.edit(&a, "未采用的 23 号。");
    let old = shelf.run(shelf.edit(&a, "票号 17。"));
    shelf.call(stale.clone(), false);
    let latest = shelf.run(shelf.edit(&a, "票号 71。"));
    let foreign = shelf.run(shelf.edit(&b, "另一个项目。"));
    let heads = shelf.run(json!({"action":"episodes","project":a["project"]}));
    assert_eq!(heads, json!([latest["receipt"]]));
    let read = |id: &Value| json!({"action":"sources","project":a["project"],"operations":[id]});
    for id in [
        &old["receipt"]["operation"],
        &foreign["receipt"]["operation"],
        &stale["operation"],
    ] {
        assert_eq!(shelf.call(read(id), false)["code"], "stale_inputs");
    }
    let pages = shelf.run(read(&latest["receipt"]["operation"]));
    assert_eq!(pages[0], latest);
    let second_season = json!({"project":a["project"],"season":2,"episode":1});
    let season_two = shelf.run(shelf.edit(&second_season, "第二季同号集。"));
    let restored = shelf.run(json!({"action":"restore","target":a,"operation":Uuid::new_v4(),
                                    "base":latest["revision"],"from":1}));
    assert_eq!(restored["text"], "票号 17。");
    assert_eq!(restored["revision"]["number"], 3);
    let heads = shelf.run(json!({"action":"episodes","project":a["project"]}));
    assert_eq!(heads.as_array().unwrap().len(), 2);
    assert!(heads.as_array().unwrap().contains(&restored["receipt"]));
    assert!(heads.as_array().unwrap().contains(&season_two["receipt"]));
    assert_eq!(shelf.call(read(&latest["receipt"]["operation"]), false)["code"], "stale_inputs");
    let restored_page = shelf.run(read(&restored["receipt"]["operation"]));
    assert_eq!(restored_page[0], restored);
    let other_season = shelf.run(read(&season_two["receipt"]["operation"]));
    assert_eq!(other_season[0], season_two);
}

#[test]
fn legacy_snapshot_reads_source_and_episode_basis_from_one_manifest() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = first["project"].clone();
    let season_doc = |season: u64, name: &str| {
        json!({"project": id.clone(), "season": season, "document": name})
    };
    let episode = |season: u64, number: u64| {
        json!({"project": id.clone(), "season": season, "episode": number})
    };
    let snapshot = |source: Value, target: Value| {
        json!({"action": "legacy_snapshot", "source": source, "target": target})
    };

    let documents = [
        ("outline", "旧故事大纲：第 1 集欠条。"),
        ("summary", "旧本季总结：票号 17。"),
        ("brief", "旧已确认简报：雨夜。"),
        ("inspiration", "旧灵感手记：开琴行。"),
    ];
    for &(name, text) in &documents {
        let saved = shelf.run(shelf.edit(&season_doc(1, name), text));
        assert_eq!(saved["revision"]["number"], 1);
    }
    let formal = shelf.run(shelf.edit(&episode(1, 1), "第一集已有正式稿。"));
    let histories_before = (
        shelf.run(json!({"action": "history", "target": season_doc(1, "outline")})),
        shelf.run(json!({"action": "history", "target": episode(1, 1)}))
    );

    for &(name, text) in &documents {
        let result = shelf.run(snapshot(season_doc(1, name), episode(1, 5)));
        assert_eq!(result["source"]["status"], "saved");
        assert_eq!(result["source"]["text"], text);
        assert_eq!(result["source"]["revision"]["number"], 1);
        assert_eq!(result["source"]["revision"]["project"], id);
        assert_eq!(result["source"]["revision"]["season"], "s1");
        assert_eq!(result["source"]["revision"]["entry"], name);
        assert!(result["source"]["receipt"]["operation"].is_string());
        assert_eq!(result["episode"]["occupied"], false);
        assert_eq!(result["episode"]["revision"]["number"], 0);
        assert_eq!(result["episode"]["revision"]["project"], id);
        assert_eq!(result["episode"]["revision"]["season"], "s1");
        assert_eq!(result["episode"]["revision"]["entry"], "ep5");
        assert!(result["episode"]["operation"].is_null());
    }

    let occupied = shelf.run(snapshot(season_doc(1, "outline"), episode(1, 1)));
    assert_eq!(occupied["episode"]["occupied"], true);
    assert_eq!(occupied["episode"]["revision"]["number"], 1);
    assert_eq!(occupied["episode"]["revision"]["entry"], "ep1");
    assert_eq!(
        occupied["episode"]["operation"],
        formal["receipt"]["operation"]
    );
    assert_eq!(
        shelf.run(json!({"action": "history", "target": season_doc(1, "outline")})),
        histories_before.0
    );
    assert_eq!(
        shelf.run(json!({"action": "history", "target": episode(1, 1)})),
        histories_before.1
    );

    let updated = shelf.run(shelf.edit(&season_doc(1, "outline"), "旧大纲第二版。"));
    let refreshed = shelf.run(snapshot(season_doc(1, "outline"), episode(1, 5)));
    assert_eq!(refreshed["source"]["text"], "旧大纲第二版。");
    assert_eq!(refreshed["source"]["revision"]["number"], 2);
    assert_eq!(refreshed["source"]["revision"]["number"], updated["revision"]["number"]);

    let empty = shelf.run(snapshot(season_doc(2, "outline"), episode(2, 1)));
    assert_eq!(empty["source"]["status"], "empty");
    assert_eq!(empty["source"]["text"], "");
    assert_eq!(empty["source"]["revision"]["number"], 0);
    assert_eq!(empty["source"]["revision"]["season"], "s2");
    assert!(empty["source"]["receipt"].is_null());
    assert_eq!(empty["episode"]["occupied"], false);
    assert_eq!(empty["episode"]["revision"]["number"], 0);

    let other = Uuid::new_v4();
    for bad in [
        snapshot(season_doc(1, "outline"), episode(2, 1)),
        snapshot(
            season_doc(1, "outline"),
            json!({"project": other, "season": 1, "episode": 1}),
        ),
        snapshot(episode(1, 1), episode(1, 5)),
        snapshot(season_doc(1, "outline"), season_doc(1, "summary")),
    ] {
        assert_eq!(shelf.call(bad, false)["code"], "different_entry");
    }
    assert_eq!(
        shelf.call(
            json!({"action": "legacy_snapshot", "source": season_doc(1, "outline")}),
            false
        )["code"],
        "format"
    );
    assert_eq!(
        shelf.call(
            json!({
                "action": "legacy_snapshot",
                "source": season_doc(1, "outline"),
                "target": episode(1, 5),
                "extra": true
            }),
            false
        )["code"],
        "format"
    );
}

#[test]
fn legacy_save_dependencies_protect_unsaved_transfer_under_lock() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = first["project"].clone();
    let map = json!({"project": id.clone(), "document": "map"});
    let outline = json!({"project": id.clone(), "season": 1, "document": "outline"});
    let summary = json!({"project": id.clone(), "season": 1, "document": "summary"});
    let ep5 = json!({"project": id.clone(), "season": 1, "episode": 5});
    let ep6 = json!({"project": id.clone(), "season": 1, "episode": 6});
    let ep7 = json!({"project": id.clone(), "season": 1, "episode": 7});
    let outline_v1 = shelf.run(shelf.edit(&outline, "旧大纲第一版"));
    let summary_v1 = shelf.run(shelf.edit(&summary, "旧总结第一版"));

    let source_dependency = |target: &Value, page: &Value| {
        json!({"target": target.clone(), "revision": page["revision"].clone()})
    };
    let empty_episode_dependency = |number: u64| {
        json!({
            "target": {"project": id.clone(), "season": 1, "episode": number},
            "revision": {"project": id.clone(), "season": "s1", "entry": format!("ep{number}"), "number": 0}
        })
    };
    let draft_text = |marker: &str| {
        format!(
            "{{\"format\":1,\"project\":\"{}\",\"entries\":[{{\"marker\":\"{marker}\"}}]}}",
            id.as_str().unwrap()
        )
    };
    let save_map = |text: &str, dependencies: Value| {
        let mut draft = shelf.edit(&map, text);
        draft["dependencies"] = dependencies;
        draft
    };

    let dependencies = json!([
        source_dependency(&outline, &outline_v1),
        source_dependency(&summary, &summary_v1),
        empty_episode_dependency(5)
    ]);
    let saved = shelf.run(save_map(&draft_text("初稿"), dependencies.clone()));
    assert_eq!(saved["revision"]["number"], 1);
    assert_eq!(shelf.read(&map)["text"], draft_text("初稿").as_str());

    // 来源换版后，同一作品锁内按旧修订拒绝保存；地图、历史和来源原文不被改写。
    let history_before = shelf.run(json!({"action": "history", "target": map}));
    let outline_v2 = shelf.run(shelf.edit(&outline, "旧大纲第二版"));
    let rejected = shelf.call(save_map(&draft_text("换版后"), dependencies.clone()), false);
    assert_eq!(rejected["code"], "stale_inputs");
    assert_eq!(shelf.read(&map)["text"], draft_text("初稿").as_str());
    assert_eq!(shelf.read(&map)["revision"]["number"], 1);
    assert_eq!(
        shelf.run(json!({"action": "history", "target": map})),
        history_before
    );
    assert_eq!(shelf.read(&outline)["text"], "旧大纲第二版");

    // 更新来源修订后可以保存；同一快照的多个依赖都在。
    let updated = shelf.run(save_map(
        &draft_text("第二版"),
        json!([
            source_dependency(&outline, &outline_v2),
            source_dependency(&summary, &summary_v1),
            empty_episode_dependency(5)
        ]),
    ));
    assert_eq!(updated["revision"]["number"], 2);

    // 无关集出现正式稿不误拦。
    shelf.run(shelf.edit(&ep7, "无关第七集正文。"));
    let after_unrelated = shelf.run(save_map(
        &draft_text("无关集之后"),
        json!([
            source_dependency(&outline, &outline_v2),
            source_dependency(&summary, &summary_v1),
            empty_episode_dependency(5)
        ]),
    ));
    assert_eq!(after_unrelated["revision"]["number"], 3);

    // 目标集在快照后新增正式稿：空版依据失效，拒绝保存且不覆盖正文。
    let ep5_saved = shelf.run(shelf.edit(&ep5, "第五集正式稿。"));
    let history_before_ep = shelf.run(json!({"action": "history", "target": map}));
    let occupied_conflict = shelf.call(
        save_map(
            &draft_text("目标已占用"),
            json!([
                source_dependency(&outline, &outline_v2),
                source_dependency(&summary, &summary_v1),
                empty_episode_dependency(5)
            ]),
        ),
        false,
    );
    assert_eq!(occupied_conflict["code"], "stale_inputs");
    assert_eq!(shelf.read(&map)["text"], draft_text("无关集之后").as_str());
    assert_eq!(shelf.read(&map)["revision"]["number"], 3);
    assert_eq!(
        shelf.run(json!({"action": "history", "target": map})),
        history_before_ep
    );
    assert_eq!(shelf.read(&ep5), ep5_saved);

    // 另一个来源换版同样拒绝；改带新版依据且不要求已占用集为空时可以保存，失效依据不会永久锁住写稿。
    let summary_v2 = shelf.run(shelf.edit(&summary, "旧总结第二版"));
    assert_eq!(
        shelf.call(
            save_map(
                &draft_text("总结已变"),
                json!([
                    source_dependency(&outline, &outline_v2),
                    source_dependency(&summary, &summary_v1),
                    empty_episode_dependency(6)
                ]),
            ),
            false,
        )["code"],
        "stale_inputs"
    );
    assert_eq!(shelf.read(&map)["revision"]["number"], 3);
    let fresh = shelf.run(save_map(
        &draft_text("重新核对"),
        json!([
            source_dependency(&outline, &outline_v2),
            source_dependency(&summary, &summary_v2),
            empty_episode_dependency(6)
        ]),
    ));
    assert_eq!(fresh["revision"]["number"], 4);
    assert_eq!(shelf.read(&ep5)["text"], "第五集正式稿。");
    assert_eq!(shelf.read(&ep6)["status"], "empty");
}

impl Drop for Shelf {
    fn drop(&mut self) {
        assert!(self
            .0
            .starts_with(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target")));
        assert!(self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("test-"));
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn writing_depends_on_the_same_saved_versions_until_publication() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let second = json!({"project": first["project"], "season": 1, "episode": 2});
    shelf.run(shelf.edit(&first, "票号 17。"));
    let mut pending = shelf.edit(&second, "她把 17 号票夹进书里。");
    pending["dependencies"] = json!([{"target":first, "revision":shelf.read(&first)["revision"]}]);
    shelf.run(shelf.edit(&first, "票号 71。"));
    assert_eq!(shelf.call(pending, false)["code"], "stale_inputs");
    assert_eq!(shelf.read(&second)["status"], "empty");
    let mut fresh = shelf.edit(&second, "她把 71 号票夹进书里。");
    fresh["dependencies"] = json!([{"target":first,"revision":shelf.read(&first)["revision"]}]);
    let saved = shelf.run(fresh.clone());
    shelf.run(shelf.edit(&first, "后来，票角褪色了。"));
    assert_eq!(shelf.run(fresh), saved);
    let other = shelf.create();
    let mut foreign = shelf.edit(&second, "另一部戏");
    foreign["dependencies"] = json!([{"target":other,"revision":shelf.read(&other)["revision"]}]);
    assert_eq!(shelf.call(foreign, false)["code"], "different_entry");
    assert_eq!(shelf.read(&second), saved);
}

#[test]
fn creating_missing_summary_invalidates_old_dependency_and_preserves_original() {
    let shelf = Shelf::new();
    let target = shelf.create();
    let id = target["project"].clone();
    let inspiration = json!({"project": id.clone(), "season": 1, "document": "inspiration"});
    let summary = json!({"project": id.clone(), "season": 1, "document": "summary"});

    let inspiration_saved = shelf.run(shelf.edit(&inspiration, "灵感原稿：雨夜末班车。"));
    let missing_summary = shelf.read(&summary);
    assert_eq!(missing_summary["status"], "empty");
    assert_eq!(missing_summary["revision"]["project"], id);
    assert_eq!(missing_summary["revision"]["season"], "s1");
    assert_eq!(missing_summary["revision"]["entry"], "summary");
    assert_eq!(missing_summary["revision"]["number"], 0);
    assert_eq!(missing_summary["text"], "");
    assert!(missing_summary["receipt"].is_null());

    let dependencies = json!([
        {"target": inspiration, "revision": inspiration_saved["revision"]},
        {"target": summary, "revision": missing_summary["revision"]}
    ]);
    let original_text = "第一集原稿：她把票夹进书里。";
    let mut unchanged = shelf.edit(&target, original_text);
    unchanged["dependencies"] = dependencies.clone();
    // 对照：来源未变化时，真实缺失总结的 rev0 依赖可以保存并由新进程读回。
    let original = shelf.run(unchanged);
    assert_eq!(original["revision"]["number"], 1);
    assert_eq!(original["text"], original_text);
    assert_eq!(shelf.read(&target), original);
    let lookup = shelf.run(json!({
        "action": "lookup",
        "target": target,
        "operation": original["receipt"]["operation"]
    }));
    assert_eq!(lookup, original);
    let history = || shelf.run(json!({"action": "history", "target": target}));
    assert_eq!(history().as_array().unwrap().len(), 1);

    let mut pending = shelf.edit(&target, "第二稿：等总结补上后再写。");
    pending["dependencies"] = dependencies;
    let summary_saved = shelf.run(shelf.edit(&summary, "作者后来新建的总结。"));
    assert_eq!(summary_saved["revision"]["number"], 1);

    let history_before = history();
    // 作者新建总结后，旧 rev0 依赖失效；原稿和历史不被覆盖。
    let rejected = shelf.call(pending, false);
    assert_eq!(rejected["code"], "stale_inputs");
    assert_eq!(shelf.read(&target), original);
    assert_eq!(shelf.read(&target)["text"], original_text);
    assert_eq!(shelf.read(&target)["revision"]["number"], 1);
    assert_eq!(history(), history_before);
    assert_eq!(shelf.read(&inspiration), inspiration_saved);
    assert_eq!(shelf.read(&summary), summary_saved);
}

#[test]
fn reopen_restore_and_recover_the_edit_in_separate_processes() {
    let shelf = Shelf::new();
    let target = shelf.create();
    let first = "林夏抽出旧纸票。\r\n票号 17。\n";
    let second = first.replace("17", "71");
    let draft = shelf.edit(&target, first);
    let saved = shelf.run(draft.clone());
    assert_eq!(saved["status"], "saved");
    assert_eq!(shelf.run(draft.clone()), saved);
    let edit = shelf.edit(&target, &second);
    shelf.run(edit.clone());
    let current = shelf.read(&target);
    assert_eq!(current["text"], second);
    assert_eq!(current["revision"]["number"], 2);
    assert_eq!(shelf.run(draft), saved);
    assert_eq!(shelf.read(&target), current);
    let restore = json!({"action":"restore","target":target,"operation":Uuid::new_v4(),
                         "base":current["revision"],"from":1});
    let restored = shelf.run(restore.clone());
    assert_eq!(shelf.run(restore), restored);
    assert_eq!(shelf.read(&target)["text"], first);
    assert_eq!(restored["revision"]["number"], 3);
    let again = shelf.run(
        json!({"action":"restore","target":target,"operation":Uuid::new_v4(),
                                "base":restored["revision"],"from":2}),
    );
    assert_eq!(again["text"], second);
    assert_eq!(shelf.read(&target)["revision"]["number"], 4);
    let history = shelf.run(json!({"action":"history","target":target}));
    assert_eq!(history.as_array().unwrap().len(), 4);
    assert_eq!(history[3]["restored_from"], 2);
    let mut changed = edit;
    changed["text"] = json!("改用相同操作号写别的文字");
    assert_eq!(shelf.call(changed, false)["code"], "operation_conflict");
    assert_eq!(shelf.read(&target)["text"], second);
}

#[test]
fn stale_draft_survives_and_cannot_cross_project_or_season() {
    let shelf = Shelf::new();
    let a = shelf.create();
    let b = shelf.create();
    assert_ne!(a["project"], b["project"]);
    let list = shelf.run(json!({"action":"list"}));
    assert_eq!(list.as_array().unwrap().len(), 2);
    let mut stale = shelf.edit(&a, "票号 17");
    shelf.run(shelf.edit(&a, "票号 71"));
    let conflict = shelf.call(stale.clone(), false);
    assert_eq!(conflict["code"], "edited");
    let lookup = json!({"action":"lookup","target":a,"operation":stale["operation"]});
    let pending = shelf.run(lookup);
    assert_eq!(pending["status"], "candidate");
    assert_eq!(pending["text"], "票号 17");
    let mut another = a.clone();
    another["season"] = json!(2);
    for other in [another, b] {
        stale["target"] = other.clone();
        assert_eq!(shelf.call(stale.clone(), false)["code"], "different_entry");
        assert_eq!(shelf.read(&other)["revision"]["number"], 0);
    }
    assert_eq!(shelf.read(&a)["text"], "票号 71");
}

#[test]
fn failed_write_preserves_the_index_and_retry_writes_once() {
    let shelf = Shelf::new();
    let target = shelf.create();
    shelf.run(shelf.edit(&target, "原稿"));
    let edit = shelf.edit(&target, "新稿");
    let dir = shelf.0.join(target["project"].as_str().unwrap());
    let manifest = dir.join("project.json");
    let before = fs::read(&manifest).unwrap();
    let blocked = dir
        .join("texts")
        .join(format!("{}.md", edit["operation"].as_str().unwrap()));
    fs::create_dir(&blocked).unwrap();
    assert_eq!(shelf.call(edit.clone(), false)["code"], "storage");
    assert_eq!(fs::read(&manifest).unwrap(), before);
    assert_eq!(shelf.read(&target)["text"], "原稿");
    fs::remove_dir(&blocked).unwrap();
    // Simulate interruption after writing a body but before publishing its revision.
    fs::write(&blocked, "新稿").unwrap();
    assert_eq!(shelf.read(&target)["text"], "原稿");
    let saved = shelf.run(edit.clone());
    assert_eq!(shelf.run(edit.clone()), saved);
    assert_eq!(shelf.read(&target)["revision"]["number"], 2);
    assert_eq!(fs::read_to_string(&blocked).unwrap(), "新稿");
    fs::write(&blocked, "外部误改").unwrap();
    assert_eq!(
        shelf.call(json!({"action":"read", "target":target}), false)["code"],
        "integrity"
    );
    assert_eq!(shelf.call(edit, false)["code"], "verify");
    let restore = json!({"action":"restore", "operation":Uuid::new_v4(), "target":target,
                         "base":saved["revision"], "from":1});
    assert_eq!(shelf.run(restore)["text"], "原稿");
    assert_eq!(shelf.read(&target)["revision"]["number"], 3);
    assert_eq!(fs::read_to_string(&blocked).unwrap(), "外部误改");
}

#[test]
fn bad_input_and_unknown_project_formats_are_not_silently_replaced() {
    let shelf = Shelf::new();
    let target = shelf.create();
    let first = shelf.edit(&target, "第一季第一集");
    let mut wrong = first.clone();
    wrong["text"] = json!("  \n");
    assert_eq!(shelf.call(wrong, false)["code"], "empty");
    let path = shelf
        .0
        .join(target["project"].as_str().unwrap())
        .join("project.json");
    let mut index: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    index["format"] = json!(999);
    let future = serde_json::to_vec(&index).unwrap();
    fs::write(&path, &future).unwrap();
    assert_eq!(shelf.call(first, false)["code"], "format");
    assert_eq!(fs::read(&path).unwrap(), future);
}

#[test]
fn two_processes_never_replace_each_others_edit() {
    let shelf = Shelf::new();
    let target = shelf.create();
    let a = shelf.edit(&target, "作者甲");
    let b = shelf.edit(&target, "作者乙");
    let (mut winner, mut loser) = std::thread::scope(|scope| {
        let handle = scope.spawn(|| shelf.invoke(a));
        let right = shelf.invoke(b);
        (handle.join().unwrap(), right)
    });
    if !winner.0 {
        std::mem::swap(&mut winner, &mut loser);
    }
    assert!(winner.0 && !loser.0, "{winner:?} {loser:?}");
    assert_eq!(loser.1["code"], "edited");
    let actual = shelf.read(&target);
    assert_eq!(actual["text"], winner.1["text"]);
    assert_eq!(actual["revision"]["number"], 1);
}

#[test]
fn unrelated_entries_keep_their_own_revision_and_order() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let mut next = first.clone();
    next["season"] = json!(2);
    let delayed = shelf.edit(&first, "第一季");
    let b = shelf.run(shelf.edit(&next, "第二季"));
    let a = shelf.run(delayed);
    assert_eq!(a["receipt"]["project_version"], 2);
    assert_eq!(b["receipt"]["project_version"], 1);
    assert_eq!(shelf.read(&first)["text"], "第一季");
    assert_eq!(shelf.read(&next)["text"], "第二季");
    for field in ["season", "episode"] {
        let mut invalid = next.clone();
        invalid[field] = json!(0);
        shelf.call(json!({"action":"read","target":invalid}), false);
    }
}

#[test]
fn catalog_keeps_series_seasons_and_episodes_distinct() {
    let shelf = Shelf::new();
    let episode = shelf.create();
    let id = &episode["project"];
    let idea = json!({"project":id,"season":1,"document":"inspiration"});
    let characters = json!({"project":id,"document":"characters"});
    let stale = shelf.edit(&idea, "候选想法");
    shelf.run(shelf.edit(&idea, "我想写一部悬疑漫剧"));
    shelf.run(shelf.edit(&characters, "两姐妹"));
    shelf.run(shelf.edit(&episode, "17"));
    shelf.run(shelf.edit(&episode, "71"));
    assert_eq!(shelf.call(stale, false)["code"], "edited");
    let books = shelf.run(json!({"action":"catalog"}));
    assert_eq!(books[0]["entries"], json!([episode, characters, idea]));
    assert!(books[0]["updated_ms"].as_u64().unwrap() > 0);
    assert_eq!(shelf.read(&idea)["text"], "我想写一部悬疑漫剧");
    assert_eq!(shelf.read(&episode)["text"], "71");
    let next = json!({"project":id,"season":2,"document":"inspiration"});
    assert_eq!(shelf.read(&next)["status"], "empty");
    for bad in [
        json!({"project":id,"document":"inspiration"}),
        json!({"project":id,"document":"characters","season":1}),
        json!({"project":id,"season":1,"document":"outline","episode":1}),
        json!({"project":id,"season":1,"document":"../bad"}),
    ] {
        assert_eq!(
            shelf.call(json!({"action":"read","target":bad}), false)["code"],
            "format"
        );
    }
}

#[cfg(unix)]
#[test]
fn redirected_text_directory_is_rejected_before_writing() {
    let shelf = Shelf::new();
    let target = shelf.create();
    let draft = shelf.edit(&target, "不要外写");
    let texts = shelf
        .0
        .join(target["project"].as_str().unwrap())
        .join("texts");
    fs::remove_dir(&texts).unwrap();
    let unrelated = shelf.0.join("unrelated");
    fs::create_dir(&unrelated).unwrap();
    std::os::unix::fs::symlink(&unrelated, texts).unwrap();
    assert_eq!(shelf.call(draft, false)["code"], "storage");
    assert_eq!(fs::read_dir(unrelated).unwrap().count(), 0);
}

#[test]
fn same_project_references_roundtrip_through_save_batch_restore_and_backup() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let map = json!({"project":id,"document":"map"});
    shelf.run(shelf.edit(&map, "{\"format\":1,\"entries\":[]}"));
    let same_ref = json!({
        "target":{"project":id,"season":1,"document":"map","entry":"ep9-entry"},
        "revision":{"project":id.as_str().unwrap(),"season":"s1","entry":"ep9-entry","number":1}
    });
    let mut save_ep = shelf.edit(&first, "同作引用的第一版");
    save_ep["references"] = json!([same_ref]);
    let saved = shelf.run(save_ep);
    assert_eq!(saved["revision"]["number"], 1);
    assert_eq!(saved["receipt"]["references"], json!([same_ref]));

    // Every call is a fresh process, so these read the saved references back from disk.
    let read_back = shelf.read(&first);
    assert_eq!(read_back["text"], "同作引用的第一版");
    assert_eq!(read_back["revision"]["number"], 1);
    assert_eq!(read_back["receipt"]["references"], json!([same_ref]));
    let looked_up = shelf.run(json!({
        "action":"lookup","target":first,"operation":saved["receipt"]["operation"]
    }));
    assert_eq!(looked_up, read_back);
    let history = shelf.run(json!({"action":"history","target":first}));
    assert_eq!(history.as_array().unwrap().len(), 1);
    assert_eq!(history[0]["references"], json!([same_ref]));

    // Batch revise inherits the published references and must keep them.
    let revised = shelf.run(json!({
        "action":"revise","project":id,
        "edits":[{
            "target":first,
            "operation":Uuid::new_v4(),
            "base":shelf.read(&first)["revision"],
            "replacement":{"text":"同作引用的批量修订"}
        }]
    }));
    assert_eq!(revised[0]["references"], json!([same_ref]));
    let after_batch = shelf.read(&first);
    assert_eq!(after_batch["text"], "同作引用的批量修订");
    assert_eq!(after_batch["revision"]["number"], 2);
    assert_eq!(after_batch["receipt"]["references"], json!([same_ref]));

    // Restoring the first version also restores its references.
    let restored = shelf.run(json!({
        "action":"restore","target":first,
        "operation":Uuid::new_v4(),
        "base":shelf.read(&first)["revision"],
        "from":1
    }));
    assert_eq!(restored["text"], "同作引用的第一版");
    assert_eq!(restored["revision"]["number"], 3);
    assert_eq!(restored["receipt"]["restored_from"], 1);
    assert_eq!(restored["receipt"]["references"], json!([same_ref]));

    let second = json!({"project":id,"season":1,"episode":2});
    let mut save_second = shelf.edit(&second, "后续页正文");
    save_second["references"] = json!([same_ref]);
    let saved_second = shelf.run(save_second);
    assert_eq!(saved_second["receipt"]["references"], json!([same_ref]));
    assert_eq!(shelf.read(&second)["receipt"]["references"], json!([same_ref]));

    let books = shelf.run(json!({"action":"catalog"}));
    assert_eq!(books.as_array().unwrap().len(), 1);
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let info = shelf.run(json!({"action":"inspect_backup","backup":backup}));
    assert_eq!(info["versions"], 5);
    assert_eq!(info["episodes"], 2);
}

#[test]
fn cross_project_references_are_rejected_before_publishing_manifest() {
    let shelf = Shelf::new();
    let first = shelf.create();
    let id = &first["project"];
    let other = shelf.run(json!({"action":"create","title":"同名别作","market":"CN"}));
    let other_id = &other["id"];
    assert_ne!(id, other_id);
    shelf.run(shelf.edit(&first, "作品甲第一版"));
    shelf.run(shelf.edit(&first, "作品甲第二版"));

    let dir = shelf.0.join(id.as_str().unwrap());
    let manifest = dir.join("project.json");
    let texts = dir.join("texts");
    let text_files = || {
        let mut names: Vec<String> = fs::read_dir(&texts)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    };
    let manifest_before = fs::read(&manifest).unwrap();
    let texts_before = text_files();
    let read_before = shelf.read(&first);
    let history_before = shelf.run(json!({"action":"history","target":first}));
    assert_eq!(history_before.as_array().unwrap().len(), 2);
    let catalog_before = shelf.run(json!({"action":"catalog"}));

    let cross_ref = json!({
        "target":{"project":other_id,"season":1,"document":"map","entry":"ep9-entry"},
        "revision":{"project":other_id.as_str().unwrap(),"season":"s1","entry":"ep9-entry","number":1}
    });
    let mut crossed = shelf.edit(&first, "正常基准的跨作引用");
    crossed["references"] = json!([cross_ref]);
    assert_eq!(shelf.call(crossed, false)["code"], "different_entry");

    assert_eq!(fs::read(&manifest).unwrap(), manifest_before);
    assert_eq!(text_files(), texts_before);
    let read_after = shelf.read(&first);
    assert_eq!(read_after["text"], read_before["text"]);
    assert_eq!(read_after["revision"], read_before["revision"]);
    assert_eq!(read_after["receipt"], read_before["receipt"]);
    let history_after = shelf.run(json!({"action":"history","target":first}));
    assert_eq!(
        history_after.as_array().unwrap().len(),
        history_before.as_array().unwrap().len()
    );
    let catalog_after = shelf.run(json!({"action":"catalog"}));
    assert_eq!(catalog_after, catalog_before);
    assert!(catalog_after
        .as_array()
        .unwrap()
        .iter()
        .any(|book| book["project"]["id"] == *id));
    let backup = shelf.run(json!({"action":"backup","project":id}));
    let info = shelf.run(json!({"action":"inspect_backup","backup":backup}));
    assert_eq!(info["versions"], 2);

    // The same project can still save with an owned reference afterwards.
    let same_ref = json!({
        "target":{"project":id,"season":1,"document":"map","entry":"ep9-entry"},
        "revision":{"project":id.as_str().unwrap(),"season":"s1","entry":"ep9-entry","number":1}
    });
    let mut allowed = shelf.edit(&first, "恢复正常同作引用");
    allowed["references"] = json!([same_ref]);
    let accepted = shelf.run(allowed);
    assert_eq!(accepted["text"], "恢复正常同作引用");
    assert_eq!(accepted["receipt"]["references"], json!([same_ref]));

    // A stale base would normally keep an unpublished Edited candidate; cross-work references are refused before that.
    let stale_base = shelf.read(&first)["revision"].clone();
    shelf.run(shelf.edit(&first, "作品甲第三版"));
    let manifest_before_stale = fs::read(&manifest).unwrap();
    let texts_before_stale = text_files();
    let history_before_stale = shelf.run(json!({"action":"history","target":first}));
    let stale_operation = Uuid::new_v4();
    let mut stale_crossed = json!({
        "action":"save","target":first,"operation":stale_operation,
        "base":stale_base,"text":"过期基准的跨作候选"
    });
    stale_crossed["references"] = json!([cross_ref]);
    assert_eq!(shelf.call(stale_crossed, false)["code"], "different_entry");
    assert_eq!(fs::read(&manifest).unwrap(), manifest_before_stale);
    assert_eq!(text_files(), texts_before_stale);
    let history_after_stale = shelf.run(json!({"action":"history","target":first}));
    assert_eq!(
        history_after_stale.as_array().unwrap().len(),
        history_before_stale.as_array().unwrap().len()
    );
    assert_eq!(
        shelf.call(
            json!({"action":"lookup","target":first,"operation":stale_operation}),
            false
        )["code"],
        "unknown"
    );
}

#[test]
fn damaged_work_is_marked_and_good_works_still_open() {
    let shelf = Shelf::new();
    let a = shelf.create();
    let b = shelf.create();
    let c = shelf.create();
    shelf.run(shelf.edit(&a, "甲作品第一页"));
    shelf.run(shelf.edit(&b, "乙作品第一页"));
    shelf.run(shelf.edit(&c, "丙作品第一页"));

    let dir_b = shelf.0.join(b["project"].as_str().unwrap());
    let manifest_b = dir_b.join("project.json");
    let truncated: &[u8] = b"{\"format\":1,\"history\":";
    fs::write(&manifest_b, truncated).unwrap();
    let listing = |dir: &PathBuf| -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        let mut texts: Vec<String> = fs::read_dir(dir.join("texts"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        texts.sort();
        names.extend(texts.into_iter().map(|name| format!("texts/{name}")));
        names
    };
    let listing_before = listing(&dir_b);

    let catalog = shelf.run(json!({"action":"catalog"}));
    let books = catalog.as_array().unwrap();
    assert_eq!(books.len(), 3, "{catalog}");
    let find = |target: &Value| {
        books
            .iter()
            .find(|book| &book["project"]["id"] == &target["project"])
            .unwrap()
            .clone()
    };
    fn keys(value: &Value) -> Vec<&str> {
        let mut names: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(|name| name.as_str())
            .collect();
        names.sort();
        names
    }
    for target in [&a, &c] {
        let book = find(target);
        assert_eq!(keys(&book), ["entries", "project", "updated_ms"], "{book}");
        assert_eq!(keys(&book["project"]), ["id", "market", "title"], "{book}");
        assert!(book["project"]["title"].is_string(), "{book}");
        assert!(book["updated_ms"].as_u64().is_some(), "{book}");
        assert!(book.get("damaged").is_none(), "{book}");
        assert!(book.get("code").is_none(), "{book}");
    }
    let damaged = find(&b);
    assert_eq!(keys(&damaged["project"]), ["id"], "{damaged}");
    assert_eq!(damaged["project"]["id"], b["project"]);
    assert!(damaged.get("updated_ms").is_none(), "{damaged}");
    assert!(damaged.get("entries").is_none(), "{damaged}");
    assert_eq!(damaged["damaged"], true, "{damaged}");
    assert!(
        damaged["code"]
            .as_str()
            .is_some_and(|code| !code.is_empty()),
        "{damaged}"
    );
    assert_eq!(books[2]["project"]["id"], b["project"], "{catalog}");

    assert_eq!(shelf.read(&a)["text"], "甲作品第一页");
    assert_eq!(shelf.read(&c)["text"], "丙作品第一页");
    assert_eq!(
        shelf.call(json!({"action":"read","target":b}), false)["code"],
        damaged["code"]
    );
    let mut listed: Vec<String> = shelf
        .run(json!({"action":"list"}))
        .as_array()
        .unwrap()
        .iter()
        .map(|project| project["id"].as_str().unwrap().to_string())
        .collect();
    listed.sort();
    let mut expected = vec![
        a["project"].as_str().unwrap().to_string(),
        c["project"].as_str().unwrap().to_string(),
    ];
    expected.sort();
    assert_eq!(listed, expected);
    shelf.run(json!({"action":"backup","project":a["project"]}));

    assert_eq!(shelf.run(json!({"action":"catalog"})), catalog);
    assert_eq!(fs::read(&manifest_b).unwrap(), truncated);
    assert_eq!(listing(&dir_b), listing_before);
}

#[test]
fn catalog_still_fails_globally_when_root_is_unreadable() {
    let shelf = Shelf::new();
    let invoke_at = |root: &PathBuf, request: Value| -> (bool, Value) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_studio-local"))
            .arg(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(request.to_string().as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        let value =
            serde_json::from_slice(&output.stdout).unwrap_or_else(|e| panic!("{e}: {output:?}"));
        (output.status.success(), value)
    };

    let file_root = shelf.0.join("not-a-directory");
    fs::write(&file_root, b"not a shelf").unwrap();
    let (ok, response) = invoke_at(&file_root, json!({"action":"catalog"}));
    assert!(!ok, "{response}");
    assert!(
        response["code"]
            .as_str()
            .is_some_and(|code| !code.is_empty()),
        "{response}"
    );

    let empty_root = shelf.0.join("empty-root");
    fs::create_dir_all(&empty_root).unwrap();
    let (ok, response) = invoke_at(&empty_root, json!({"action":"catalog"}));
    assert!(ok, "{response}");
    assert_eq!(response, json!([]));
}
