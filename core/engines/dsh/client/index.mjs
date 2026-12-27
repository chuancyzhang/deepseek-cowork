// Confirm that Cordis resolved the same extension that exposes the plugin UI.
export const name = 'cowork-client'
export function apply(ctx) {
  ctx.provide('coworkClient', { protocol: 1 })
}
