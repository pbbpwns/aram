// The app's window: what the overlay is doing, plus its settings. State comes from the main process.
const $ = (id) => document.getElementById(id);

function render(state) {
  $('version').textContent = `Version ${state.version}${state.dataUpdated ? ` · data from ${new Date(state.dataUpdated).toLocaleDateString()}` : ''}`;
  $('status').textContent = state.status;
  $('detail').textContent = state.detail || '';
  $('dot').className = `dot ${state.tone}`;
  $('overlayEnabled').checked = state.overlayEnabled;
  $('showWindowAtLaunch').checked = state.showWindowAtLaunch;
  $('loginRow').hidden = state.openAtLogin === null;
  $('openAtLogin').checked = Boolean(state.openAtLogin);
  $('update').hidden = !state.updateVersion;
  $('updateText').textContent = `Version ${state.updateVersion} is available`;
}

for (const id of ['overlayEnabled', 'showWindowAtLaunch', 'openAtLogin']) {
  $(id).addEventListener('change', (event) => window.aram.set(id, event.target.checked));
}
$('site').addEventListener('click', () => window.aram.open('site'));
$('download').addEventListener('click', () => window.aram.open('download'));
$('quit').addEventListener('click', () => window.aram.quit());

window.aram.onState(render);
window.aram.getState().then(render);
