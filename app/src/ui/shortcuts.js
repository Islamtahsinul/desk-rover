// Keyboard shortcuts (bus 'keydown': core emits it after the 3D view had its turn and never while typing).
// Listed in the Help dialog. Skips events another handler already used (defaultPrevented) and
// any with Ctrl, Alt or Cmd, so browser shortcuts keep working.

const VIEW_KEYS = { h: 'home', f: 'front', b: 'rear', l: 'left', r: 'right', t: 'top', u: 'under', s: 'stage' };

export function installShortcuts(app, ctx) {
  return app.bus.on('keydown', (e) => {
    if (!e || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const st = app.state.get();
    if (st.ui.help) return; // the dialog handles its own keys
    const k = e.key;
    const lower = typeof k === 'string' && k.length === 1 ? k.toLowerCase() : k;
    let done = true;
    if (/^[0-9]$/.test(k)) done = app.state.setStep(Number(k));
    else if (k === '[') done = app.state.setStep(st.step - 1) || true;
    else if (k === ']') done = app.state.setStep(st.step + 1) || true;
    else if (k === '?') app.state.setUi({ help: true });
    else if (k === 'Escape') {
      if (st.ui.isolate) ctx.isolate(null);
      else if (st.ui.stepsOpen) app.state.setUi({ stepsOpen: false });
      else if (st.selection || st.ui.line) ctx.selectKey(null);
      else done = false;
    } else if (!ctx.webgl) done = false;
    else if (lower === 'e') ctx.explode.toggle();
    else if (lower === 'x') ctx.toggleXray();
    else if (lower === 'i') ctx.toggleIsolate();
    else if (VIEW_KEYS[lower]) app.state.setView(VIEW_KEYS[lower]);
    else done = false;
    if (done) e.preventDefault();
  });
}
