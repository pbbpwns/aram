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
  renderResult(state.result);
  renderRiot(state);
}

const PLATFORM_NAMES = { sg2: 'SEA (SG2)', ph2: 'PH2', th2: 'TH2', tw2: 'TW2', vn2: 'VN2', kr: 'KR', jp1: 'JP', oc1: 'OCE', na1: 'NA', br1: 'BR', la1: 'LAN', la2: 'LAS', euw1: 'EUW', eun1: 'EUNE', tr1: 'TR', ru: 'RU', me1: 'ME' };

function renderRiot(state) {
  const select = $('platform');
  if (!select.options.length) {
    for (const platform of state.platforms) select.append(new Option(PLATFORM_NAMES[platform] || platform, platform));
  }
  select.value = state.platform;
  const status = $('riotStatus');
  status.className = state.riotKeyError ? 'error' : '';
  status.textContent = state.riotKeyError || (state.riotKeySaved ? 'Key saved on this computer · shown in the Match list' : 'Needs a Riot API key');
  $('riotKey').placeholder = state.riotKeySaved ? 'Paste a new key to replace it' : 'Paste a Riot API key (RGAPI-…)';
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
  const icon = championIcon(player);
  const who = element('div');
  const details = [player.me ? `${player.name} (you)` : player.name, player.rank, player.mastery ? `M${player.mastery}` : ''].filter(Boolean);
  who.append(element('strong', '', player.champion), element('small', '', details.join(' · ')));
  const level = element('span', 'level', player.dead ? `${player.respawn}s` : `Lv ${player.level}`);
  row.append(icon, who, level, element('span', 'kda', `${player.kills}/${player.deaths}/${player.assists}`));
  return row;
}

function renderMatch(match) {
  const players = $('players');
  players.replaceChildren();
  $('gameTime').textContent = match ? clock(match.gameTime) : '';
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

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const kda = (player) => `${player.kills}/${player.deaths}/${player.assists}`;

function championIcon(player, className) {
  const icon = element('img', className);
  icon.src = CHAMPION_ICON.replace('{key}', player.icon);
  icon.alt = '';
  return icon;
}

function finalRow(player, isMvp) {
  const row = element('div', `final${player.me ? ' me' : ''}`);
  const who = element('div');
  who.append(element('strong', '', `${isMvp ? '★ ' : ''}${player.champion}`), element('small', '', [player.name, player.rank].filter(Boolean).join(' · ')));
  row.append(championIcon(player), who, element('span', 'kda', kda(player)), element('span', 'cs', `${player.cs}`));
  return row;
}

// Result screen: your team first, the MVP called out, and a footer so a shared image says where it came from.
function renderResult(result) {
  $('result').hidden = !result;
  if (!result) return;
  const card = $('card');
  card.className = result.win ? 'win' : 'loss';
  $('outcome').textContent = result.win ? 'VICTORY' : 'DEFEAT';
  $('resultMeta').textContent = `${clock(result.gameTime)} · ${new Date(result.endedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const mvp = result.players[result.mvp];
  const mvpBox = $('mvp');
  mvpBox.replaceChildren();
  if (mvp) {
    const text = element('div');
    text.append(element('b', '', 'MVP'), element('strong', '', `${mvp.champion} · ${kda(mvp)}`), element('small', '', mvp.me ? `${mvp.name} (you)` : mvp.name));
    mvpBox.append(championIcon(mvp), text);
  }
  const mine = (result.players.find((player) => player.me) || {}).team;
  const order = mine === 'CHAOS' ? [TEAMS[1], TEAMS[0]] : TEAMS;
  const teams = $('finalTeams');
  teams.replaceChildren();
  for (const [team, label, tone] of order) {
    const column = element('div');
    const members = result.players.map((player, index) => [player, index]).filter(([player]) => player.team === team);
    column.append(element('div', `team-name ${tone}`, `${label}${team === mine ? ' (you)' : ''}`), ...members.map(([player, index]) => finalRow(player, index === result.mvp)));
    teams.append(column);
  }
}

$('share').addEventListener('click', async () => {
  const rect = $('card').getBoundingClientRect();
  await window.aram.share({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  $('share').textContent = 'Copied!';
  setTimeout(() => { $('share').textContent = 'Copy image'; }, 1500);
});
$('closeResult').addEventListener('click', () => { window.aram.dismissResult(); renderResult(null); });
window.aram.onResult(renderResult);

$('platform').addEventListener('change', (event) => window.aram.set('platform', event.target.value));
$('riotForm').addEventListener('submit', (event) => {
  event.preventDefault();
  window.aram.set('riotKey', $('riotKey').value);
  $('riotKey').value = '';
});

for (const id of ['overlayEnabled', 'showWindowAtLaunch', 'openAtLogin']) {
  $(id).addEventListener('change', (event) => window.aram.set(id, event.target.checked));
}
$('site').addEventListener('click', () => window.aram.open('site'));
$('download').addEventListener('click', () => window.aram.open('download'));
$('quit').addEventListener('click', () => window.aram.quit());

window.aram.onState(render);
window.aram.onMatch(renderMatch);
window.aram.getState().then(render);
