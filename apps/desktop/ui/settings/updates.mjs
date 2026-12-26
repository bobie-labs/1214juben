import { modal } from '../shell/common.mjs'
import { updateUnavailable } from './update-core.mjs'

export function updates() {
  modal('版本更新', `<section class="update-panel" aria-live="polite"><p role="alert">${updateUnavailable()}</p></section>`)
}
