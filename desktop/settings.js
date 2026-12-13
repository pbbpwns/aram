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
  renderMatch(state.match);
}

const CHAMPION_ICON = 'https://opgg-static.akamaized.net/meta/images/lol/latest/champion/{key}.png?image=q_auto:good,f_png,w_64,h_64';
const TEAMS = [['ORDER', 'Blue team', 'blue'], ['CHAOS', 'Red team', 'red']];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function playerRow(player) {
  const row = element('div', `player${player.me ? ' me' : ''}${player.dead ? ' dead' : ''}`);
  const icon = element('img');
  icon.src = CHAMPION_ICON.replace('{key}', player.icon);
  icon.alt = '';
  const who = element('div');
  who.append(element('strong', '', player.champion), element('small', '', player.me ? `${player.name} (you)` : player.name));
  const level = element('span', 'level', player.dead ? `${player.respawn}s` : `Lv ${player.level}`);
  row.append(icon, who, level, element('span', 'kda', `${player.kills}/${player.deaths}/${player.assists}`));
  return row;
}

function renderMatch(match) {
  const players = $('players');
  players.replaceChildren();
  $('gameTime').textContent = match ? `${Math.floor(match.gameTime / 60)}:${String(match.gameTime % 60).padStart(2, '0')}` : '';
  if (!match) {
    players.append(element('p', 'match-empty', 'The ten players show up here once a game has started.'));
    return;
  }
  for (const [team, label, tone] of TEAMS) {
    const members = match.players.filter((player) => player.team === team);
    if (!members.length) continue;
    players.append(element('div', `team-name ${tone}`, label), ...members.map(playerRow));
  }
}

for (const id of ['overlayEnabled', 'showWindowAtLaunch', 'openAtLogin']) {
  $(id).addEventListener('change', (event) => window.aram.set(id, event.target.checked));
}
$('site').addEventListener('click', () => window.aram.open('site'));
$('download').addEventListener('click', () => window.aram.open('download'));
$('quit').addEventListener('click', () => window.aram.quit());

window.aram.onState(render);
window.aram.onMatch(renderMatch);
window.aram.getState().then(render);
