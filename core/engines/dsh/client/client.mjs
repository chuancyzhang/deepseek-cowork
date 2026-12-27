// Native DSH client module. This surface is for plugin configuration only.
// The conversation and its only submission path live in Cowork.
window.__ModuleLoader__.load({
  id: '@cowork/dsh-client',
  factory: () => ({
    inject: ['layout', 'pluginNavigation'],
    apply(ctx) {
      const open = () => {
        // Allow a plugin to open its own native panel. Closing the last
        // panel returns to the inventory, keeping chat in Cowork.
        const panel = ctx.layout.panelInfo.getSnapshot().activePanelId
        if (!panel || panel === 'conversation') {
          ctx.pluginNavigation.openList()
        }
      }
      ctx.pluginNavigation.openList()
      ctx.effect(() => ctx.layout.panelInfo.subscribe(open))
      // Keep the plugin page and its own dialogs. Cowork owns the surrounding shell.
      const style = document.createElement('style')
      style.textContent = `
        html[data-cowork-surface="plugins"] div:has(> [data-shell-overlay]) {
          grid-template-columns: minmax(0, 1fr) !important;
        }
        html[data-cowork-surface="plugins"] div:has(> [data-shell-overlay]) > div:not([data-shell-overlay]):not(:has(> [data-global-panel])) {
          display: none !important;
        }
        html[data-cowork-surface="plugins"] div:has(> [data-global-panel]) {
          grid-column: 1 !important;
        }
      `
      document.head.append(style)
      ctx.effect(() => () => style.remove())
      document.documentElement.dataset.coworkSurface = 'plugins'
      ctx.effect(() => () => { delete document.documentElement.dataset.coworkSurface })
    },
  }),
  meta: () => ({ stylesheets: {} }),
})
