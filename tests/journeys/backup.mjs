import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

export async function backupJourney(page,button,shot,call,project,revision) {
  const open=async()=>{
    await button(page,'本机存储').click()
    await page.getByLabel('要备份的作品').waitFor()
  }
  const upload=buffer=>page.locator('.store-restore input[type=file]').setInputFiles({
    name:'我的第一部.juben',mimeType:'application/json',buffer,
  })
  const count=async()=>(await call({action:'list'})).length
  const before=await count()
  await open()
  await page.getByLabel('要备份的作品').selectOption(project.id)
  await shot(page,'backup')
  const [file]=await Promise.all([page.waitForEvent('download'),button(page,'下载作品备份').click()])
  assert.ok(file.suggestedFilename().endsWith('.juben'))
  const content=await readFile(await file.path())
  await file.delete()
  assert.ok(content.includes('第二季从票箱打开开始。'))
  assert.ok(content.includes('票号 17'))
  assert.ok(!content.includes('草稿仍留在输入框'))
  const bad=JSON.parse(content)
  bad.data.texts[0]='字节已变'
  await upload(Buffer.from(JSON.stringify(bad)))
  await page.locator('.store-tools [role=alert]').filter({hasText:'不完整'}).waitFor()
  assert.equal(await page.getByLabel('副本名称').count(),0)
  await upload(content)
  await page.getByLabel('副本名称').waitFor()
  await button(page,'关闭').click()
  assert.equal(await count(),before)
  await open()
  await upload(content)
  await page.getByLabel('副本名称').fill('旧车库的夏天')
  await shot(page,'restore')
  await button(page,'恢复为新作品').click()
  const copy=page.locator('.cover').filter({hasText:'旧车库的夏天'})
  await copy.waitFor()
  assert.equal(await count(),before+1)
  await page.reload()
  await copy.click()
  await page.getByLabel('创作灵感').waitFor()
  assert.equal(await page.locator('#text').inputValue(),'第二季从票箱打开开始。')
  const replacement=(await call({action:'list'})).find(p=>p.title==='旧车库的夏天')
  assert.notEqual(replacement.id,project.id)
  const target={project:replacement.id,season:1,episode:1}
  const prior=await call({action:'read',target})
  assert.equal(prior.text,revision)
  await call({action:'restore',target,operation:crypto.randomUUID(),from:1,base:prior.revision})
  assert.equal((await call({action:'read',target:{...target,project:project.id}})).text,revision)
  console.log('Journey verified: backup, reject tampering, cancel, recover seasons and history without changing original')

  await button(page,'作品首页').click()
  await page.locator('.cover').first().waitFor()
  await button(page,'本机存储').click()
  await page.getByLabel('要备份的作品').waitFor()
  const tools=page.locator('.store-tools')
  await tools.getByText('导入第一季散稿',{exact:true}).waitFor()
  for (const example of ['1.txt','010.md','第2集 风起.txt'])
    await tools.getByText(example,{exact:true}).waitFor()
  const alert=tools.locator('[role=alert]')
  const draftInput=page.locator('.store-import input[type=file]')
  const draftForm=page.locator('.draft-preview form')
  const shown=text=>text.replace(/\r\n?/g,'\n')
  const uploadDrafts=files=>draftInput.setInputFiles(files.map(([name,body])=>({
    name,mimeType:name.endsWith('.md')?'text/markdown':'text/plain',
    buffer:Buffer.isBuffer(body)?body:Buffer.from(body,'utf8'),
  })))
  const shelfActions=[]
  const draftRequests=[]
  const modelCalls=[]
  const goalReads=[]
  const invalidRequests=[]
  const watch=request=>{
    const url=new URL(request.url())
    const path=url.pathname
    if (path==='/api/shelf'&&request.method()==='POST') {
      try {
        const body=request.postDataJSON()
        shelfActions.push(body.action)
        if (body.action==='import_drafts') draftRequests.push(body)
      } catch {}
    } else if (path.startsWith('/api/goal')) {
      let body
      try { body=request.postDataJSON() } catch {}
      const keys=body&&typeof body==='object'&&!Array.isArray(body)?Object.keys(body):[]
      if (path==='/api/goal'&&request.method()==='POST'&&url.search===''&&keys.length===1&&keys[0]==='action'&&body.action==='progress')
        goalReads.push(body)
      else {
        invalidRequests.push({method:request.method(),url:path+url.search,body:body??null})
        modelCalls.push('/api/goal')
      }
    } else if (path.startsWith('/api/')) {
      modelCalls.push(path)
    }
  }
  const resetTraffic=()=>{
    shelfActions.length=0
    draftRequests.length=0
    modelCalls.length=0
    goalReads.length=0
    invalidRequests.length=0
  }
  page.on('request',watch)
  const current=await count()
  const first='第一集：票号 17 改成 71。\r\n落款 <b>不是标签</b> & "原样"。  \n\n'
  const second='第二集：风从站台吹进来。😀\n  保留行首空格\r\n'
  const last='第十集：尾班车的灯灭了。<i>尾集</i>\r\n'
  const lastBytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(last,'utf8')])

  resetTraffic()
  await uploadDrafts([['1.txt','重复甲'],['第1集 旧稿.md','重复乙']])
  await alert.filter({hasText:'第 1 集对应多份文件'}).waitFor()
  assert.match(await alert.innerText(),/1\.txt/)
  assert.match(await alert.innerText(),/第1集 旧稿\.md/)
  assert.equal(await draftForm.count(),0)
  await uploadDrafts([['3.txt',Buffer.from([0xff,0xfe,0xfd])]])
  await alert.filter({hasText:'不是有效的 UTF-8'}).waitFor()
  assert.match(await alert.innerText(),/3\.txt/)
  await uploadDrafts([['4.md',' \r\n\t']])
  await alert.filter({hasText:'没有正文'}).waitFor()
  assert.match(await alert.innerText(),/4\.md/)
  await uploadDrafts([
    ['第0集.txt','非法零'],['2024年总结.txt','年份'],['第2季 风起.txt','季号'],['故事.pdf','其他格式'],
  ])
  await alert.filter({hasText:'故事.pdf'}).waitFor()
  const problems=await alert.innerText()
  for (const part of ['第0集.txt','集号无效','2024年总结.txt','没有明确集号','第2季 风起.txt','故事.pdf','PDF'])
    assert.ok(problems.includes(part),part)
  assert.equal(await draftForm.count(),0)
  assert.equal(await count(),current)
  assert.equal(shelfActions.includes('import_drafts'),false)
  assert.deepEqual(modelCalls,[])
  assert.deepEqual(goalReads,[])
  assert.deepEqual(invalidRequests,[])
  resetTraffic()

  await uploadDrafts([['10.md',lastBytes],['1.txt',first],['第2集 风起.txt',second]])
  await draftForm.waitFor()
  assert.match(await page.locator('.draft-summary').innerText(),/共 3 集：第 1、2、10 集/)
  assert.match(await page.locator('.draft-gaps').innerText(),/缺号：第 3 至 9 集/)
  const rows=page.locator('.draft-list li')
  assert.equal(await rows.count(),3)
  for (const [index,number,name] of [[0,1,'1.txt'],[1,2,'第2集 风起.txt'],[2,10,'10.md']]) {
    assert.equal(await rows.nth(index).locator('b').innerText(),'第 '+number+' 集')
    assert.equal(await rows.nth(index).locator('.draft-file').innerText(),name)
  }
  assert.match(await rows.nth(0).locator('.draft-snippet').innerText(),/<b>不是标签<\/b>/)
  assert.match(await rows.nth(1).locator('.draft-snippet').innerText(),/😀/)
  assert.equal(await page.locator('.draft-snippet b,.draft-snippet i').count(),0)
  await shot(page,'import-drafts')
  await page.locator('.draft-cancel').click()
  assert.equal(await draftForm.count(),0)
  assert.equal(await count(),current)
  assert.equal(shelfActions.includes('import_drafts'),false)
  resetTraffic()
  await uploadDrafts([['10.md',lastBytes],['1.txt',first],['第2集 风起.txt',second]])
  await draftForm.waitFor()
  await button(page,'关闭').click()
  assert.equal(await count(),current)
  assert.equal(shelfActions.includes('import_drafts'),false)

  resetTraffic()
  await button(page,'本机存储').click()
  await page.getByLabel('要备份的作品').waitFor()
  await uploadDrafts([['10.md',lastBytes],['1.txt',first],['第2集 风起.txt',second]])
  await draftForm.waitFor()
  await page.getByLabel('作品名称').fill(project.title)
  await page.getByLabel('中国',{exact:true}).check()
  resetTraffic()
  await button(page,'导入为第一季作品').click()
  await page.locator('#notice').filter({hasText:'已作为独立作品导入第 1 季'}).waitFor()
  await page.locator('.cover').first().waitFor()
  assert.equal(shelfActions.filter(action=>action==='import_drafts').length,1)
  assert.equal(shelfActions.filter(action=>action==='catalog').length,1)
  assert.ok(shelfActions.every(action=>action==='import_drafts'||action==='catalog'),shelfActions.join(','))
  assert.equal(shelfActions.includes('save'),false)
  assert.deepEqual(modelCalls,[])
  assert.deepEqual(goalReads,[{action:'progress'}])
  assert.deepEqual(invalidRequests,[])
  assert.equal(draftRequests.length,1)
  assert.deepEqual(Object.keys(draftRequests[0]).sort(),['action','episodes','market','title'])
  assert.deepEqual(draftRequests[0].episodes.map(row=>row.episode),[1,2,10])
  assert.deepEqual(draftRequests[0].episodes.map(row=>row.text),[first,second,last])
  for (const row of draftRequests[0].episodes)
    assert.deepEqual(Object.keys(row).sort(),['episode','text'])
  const afterImport=await call({action:'catalog'})
  assert.equal(afterImport.length,current+1)
  const sameName=afterImport.filter(book=>book.project.title===project.title)
  assert.equal(sameName.length,2)
  const imported=sameName.find(book=>book.project.id!==project.id)
  assert.ok(imported)
  assert.ok(sameName.some(book=>book.project.id===project.id))
  assert.equal(imported.project.market,'CN')
  assert.equal(imported.entries.length,3)
  const importedId=imported.project.id
  for (const [episode,text] of [[1,first],[2,second],[10,last]]) {
    const pageTarget={project:importedId,season:1,episode}
    const saved=await call({action:'read',target:pageTarget})
    assert.equal(saved.status,'saved')
    assert.equal(saved.revision.number,1)
    assert.equal(saved.text,text)
    assert.equal((await call({action:'history',target:pageTarget})).length,1)
  }
  assert.equal((await call({action:'read',target:{project:project.id,season:1,episode:1}})).text,revision)
  assert.equal(await count(),current+1)
  assert.deepEqual(modelCalls,[])

  await page.reload()
  const importedCover=page.locator('.cover[data-project="'+importedId+'"]')
  await importedCover.waitFor()
  assert.equal(await importedCover.locator('.small-badge').innerText(),'第 1 季')
  assert.equal(await importedCover.locator('.numbers .sr').textContent(),'3 集')
  assert.match(await importedCover.textContent(),/中国市场/)
  await importedCover.click()
  for (const [number,text] of [[10,last],[1,first],[2,second]]) {
    await page.locator('button[data-ep="'+number+'"]').click()
    await page.getByRole('heading',{name:'第 1 季 · 第 '+number+' 集'}).waitFor()
    await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
    assert.equal(await page.locator('#text').inputValue(),shown(text))
  }
  await page.locator('button[data-ep="1"]').click()
  await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
  const edited=shown(first)+'\n作者补写一句。'
  await page.locator('#text').fill(edited)
  await page.locator('#save').click()
  await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),edited)
  assert.equal((await call({action:'read',target:{project:importedId,season:1,episode:1}})).text,edited)
  assert.equal((await call({action:'read',target:{project:importedId,season:1,episode:1}})).revision.number,2)
  assert.equal((await call({action:'read',target:{project:importedId,season:1,episode:10}})).text,last)
  assert.equal((await call({action:'read',target:{project:importedId,season:1,episode:10}})).revision.number,1)

  await button(page,'作品首页').click()
  await page.locator('.cover').first().waitFor()
  await button(page,'本机存储').click()
  await page.getByLabel('要备份的作品').waitFor()
  await page.getByLabel('要备份的作品').selectOption(importedId)
  const [draftFile]=await Promise.all([page.waitForEvent('download'),button(page,'下载作品备份').click()])
  const draftBackup=await readFile(await draftFile.path())
  await draftFile.delete()
  assert.ok(draftBackup.includes('尾班车的灯灭了'))
  assert.ok(draftBackup.includes('作者补写一句'))
  await button(page,'关闭').click()
  await page.locator('.cover[data-project="'+importedId+'"]').click()
  await page.locator('button[data-move=season]').waitFor()
  await page.locator('button[data-move=season]').click()
  await page.locator('.continue-season').waitFor()
  assert.match(await page.locator('.continue-season').innerText(),/第 2 季/)
  await page.locator('.continue-season').click()
  await page.getByLabel('创作灵感').waitFor()
  await page.locator('.idea-body .eyebrow').waitFor()
  assert.equal(await page.locator('.idea-body .eyebrow').innerText(),'中国市场　·　第 2 季')
  const nextSeason='第二季从尾班车的灯灭之后开始。'
  await page.locator('#text').fill(nextSeason)
  await page.locator('#save').click()
  await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),nextSeason)
  assert.equal((await call({action:'read',target:{project:importedId,season:2,document:'inspiration'}})).text,nextSeason)
  assert.equal((await call({action:'read',target:{project:importedId,season:1,episode:10}})).text,last)

  await button(page,'作品首页').click()
  await page.locator('.cover').first().waitFor()
  await button(page,'本机存储').click()
  await page.getByLabel('要备份的作品').waitFor()
  const anonymous=Array.from({length:200},(_,index)=>{
    const number=200-index
    return [String(number).padStart(3,'0')+'.md','匿名第'+number+'集\n'+'风'.repeat(number%7+1)]
  })
  resetTraffic()
  await uploadDrafts(anonymous)
  await draftForm.waitFor()
  assert.match(await page.locator('.draft-summary').innerText(),/共 200 集：第 1 至 200 集/)
  assert.equal(await page.locator('.draft-list li').count(),200)
  assert.equal(await page.locator('.draft-list li').first().locator('.draft-file').innerText(),'001.md')
  assert.equal(await page.locator('.draft-list li').last().locator('.draft-file').innerText(),'200.md')
  await page.getByLabel('作品名称').fill('两百集匿名样稿')
  await page.getByLabel('北美',{exact:true}).check()
  resetTraffic()
  await button(page,'导入为第一季作品').click()
  await page.locator('#notice').filter({hasText:'两百集匿名样稿'}).waitFor()
  await page.locator('.cover').first().waitFor()
  assert.equal(shelfActions.filter(action=>action==='import_drafts').length,1)
  assert.equal(shelfActions.filter(action=>action==='catalog').length,1)
  assert.equal(shelfActions.includes('save'),false)
  assert.deepEqual(modelCalls,[])
  assert.deepEqual(goalReads,[{action:'progress'}])
  assert.deepEqual(invalidRequests,[])
  assert.equal(draftRequests.length,1)
  assert.equal(draftRequests[0].episodes.length,200)
  assert.deepEqual(draftRequests[0].episodes.map(row=>row.episode),Array.from({length:200},(_,index)=>index+1))
  const allBooks=await call({action:'catalog'})
  const bulk=allBooks.find(book=>book.project.title==='两百集匿名样稿')
  assert.ok(bulk)
  assert.equal(bulk.project.market,'NA')
  assert.equal(bulk.entries.length,200)
  const bulkOne=await call({action:'read',target:{project:bulk.project.id,season:1,episode:1}})
  const bulkTail=await call({action:'read',target:{project:bulk.project.id,season:1,episode:200}})
  assert.equal(bulkOne.revision.number,1)
  assert.equal(bulkTail.revision.number,1)
  assert.equal(bulkOne.text,'匿名第1集\n'+'风'.repeat(1%7+1))
  assert.equal(bulkTail.text,'匿名第200集\n'+'风'.repeat(200%7+1))
  const bulkBackup=await call({action:'backup',project:bulk.project.id})
  const bulkInfo=await call({action:'inspect_backup',backup:bulkBackup})
  assert.equal(bulkInfo.episodes,200)
  assert.equal(bulkInfo.versions,200)
  page.off('request',watch)
  console.log('Journey verified: draft season import formats, validation, cancel, same-name, reopen, backup and next season')
}
