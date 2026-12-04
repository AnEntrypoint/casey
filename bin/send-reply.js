import { caseDeliveryTarget } from '../src/hooks/handler.js'
import { operatorSendRefusal } from '../src/hooks/staff-outbound.js'

export function makeSendReply(casey) {
  return async (caseRow, text) => {
    const noStart = await operatorSendRefusal(casey.store, caseRow)
    if (noStart) throw new Error(noStart)
    const a = casey.adapters[caseRow.channel]
    if (!a?.send) {
      throw new Error(`no adapter for channel "${caseRow.channel}" -- nothing was sent`)
    }
    return a.send({ to: caseDeliveryTarget(caseRow), text })
  }
}
