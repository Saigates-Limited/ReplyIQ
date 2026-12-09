// The ONE place ReplyIQ gets a return label from a carrier system.
// Today: Royal Mail Click & Drop (POST /returns, src/returns/clickDrop.ts). Later, once the app connections exist, this can ask
// Pack & Go for the label instead, so only one app holds the Royal Mail key: replace the body of makeReturnLabel() and keep
// its signature. Approval, the duplicate lock, the shared pause, matching and attaching live in clickdropLabels.ts and do not
// care where the label came from.
import { cdCreateReturn, ClickDropError, type CdEnv, type ReturnAddressIn, type DecodedDoc } from './clickDrop'

export type ReturnLabelRequest = { reference: string; serviceCode: string; customer: ReturnAddressIn }
export type ReturnLabel = { trackingNumber: string; label: DecodedDoc; qr: DecodedDoc; providerItemId: string | null; serviceCode: string }
export { ClickDropError as LabelProviderError }

export async function makeReturnLabel(env: CdEnv, req: ReturnLabelRequest): Promise<ReturnLabel> {
  const r = await cdCreateReturn(env, req.customer, req.reference, req.serviceCode)
  if (!r.label || (r.label.mime !== 'application/pdf' && r.label.mime !== 'image/png'))
    throw new ClickDropError(`Royal Mail made label ${r.tracking} but sent no readable PDF or PNG. Check Click & Drop for ${req.reference}.`, 502, 'bad_response', true, 200)
  return { trackingNumber: r.tracking, label: r.label, qr: r.qr, providerItemId: r.uniqueItemId, serviceCode: r.serviceCode }
}
