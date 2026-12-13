const fs = require('fs');
const path = require('path');

const opggBase = 'https://op.gg/lol/modes/aram-mayhem';
const pages = ['augments', 'skills', 'items'];
const aliases = {
  'Aurelion Sol': 'aurelionsol',
  'Dr. Mundo': 'drmundo',
  'Jarvan IV': 'jarvaniv',
  'Lee Sin': 'leesin',
  'Master Yi': 'masteryi',
  'Miss Fortune': 'missfortune',
  'Nunu & Willump': 'nunu',
  'Renata Glasc': 'renata',
  'Tahm Kench': 'tahmkench',
  'Twisted Fate': 'twistedfate',
  Wukong: 'monkeyking',
  'Xin Zhao': 'xinzhao',
};

function nextPayloads(html) {
  const expression = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  return [...html.matchAll(expression)].flatMap((match) => { try { return [JSON.parse(match[1])]; } catch { return []; } });
}

function extractArrays(payload) {
  const arrays = [];
  const marker = '"data":[';
  for (let start = 0; (start = payload.indexOf(marker, start)) !== -1; start += marker.length) {
    const arrayStart = start + marker.length - 1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = arrayStart; index < payload.length; index += 1) {
      const character = payload[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') inString = true;
      else if (character === '[') depth += 1;
      else if (character === ']' && --depth === 0) {
        try { arrays.push(JSON.parse(payload.slice(arrayStart, index + 1))); } catch { /* Continue scanning. */ }
        break;
      }
    }
  }
  return arrays;
}

function findList(candidates, property) { return candidates.find((list) => list.some((entry) => entry && property in entry)) || []; }
function slimItem(item) { return { name: item.name, image_url: item.image_url }; }
function slimMetric(entry) { return { pick_rate: entry.pick_rate, win_rate: entry.win_rate, play: entry.play }; }

function topSkillOrders(html) {
  const start = html.indexOf('Skill order');
  const section = html.slice(start, html.indexOf('All Skills', start));
  const keys = [...section.matchAll(/>([QWE])<\/strong>/g)].map((match) => match[1]);
  const orders = Array.from({ length: Math.floor(keys.length / 3) }, (_, index) => keys.slice(index * 3, index * 3 + 3));
  return orders.filter((order, index) => orders.findIndex((candidate) => candidate.join('') === order.join('')) === index).slice(0, 5);
}

async function fetchText(url) {
  const response = await fetch(url, { headers: { 'User-Agent': 'aram-mayhem-catalog/1.0' } });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  return response.text();
}

async function fetchChampion(slug, name) {
  const [augmentsHtml, skillsHtml, itemsHtml] = await Promise.all(pages.map((page) => fetchText(`${opggBase}/${slug}/${page}`)));
  const augmentCandidates = nextPayloads(augmentsHtml).flatMap(extractArrays);
  const skillCandidates = nextPayloads(skillsHtml).flatMap(extractArrays);
  const itemCandidates = nextPayloads(itemsHtml).flatMap(extractArrays);
  const augments = findList(augmentCandidates, 'performance').filter((entry) => typeof entry.name === 'string').map((entry) => ({ name: entry.name, largeIcon: entry.largeIcon, popular: entry.popular, performance: entry.performance, desc: entry.desc }));
  const abilities = findList(skillCandidates, 'max_rank').map((skill) => ({ key: skill.key, name: skill.name, image_url: skill.image_url }));
  const coreBuilds = findList(itemCandidates, 'metaBuildItems').map((entry) => ({ ...slimMetric(entry), metaBuildItems: entry.metaBuildItems.map(slimItem) }));
  const boots = findList(itemCandidates, 'metaItem').map((entry) => ({ ...slimMetric(entry), metaItem: slimItem(entry.metaItem) }));
  return { name, augments, skills: { abilities, orders: topSkillOrders(skillsHtml) }, items: { coreBuilds, boots } };
}

function slugFor(name) { return aliases[name] || name.toLowerCase().replace(/&/g, 'and').replace(/['.]/g, '').replace(/\s+/g, '-'); }

function parseJsonFile(file) {
  try {
    const contents = fs.readFileSync(file, 'utf8');
    // The first "= {" is the data assignment; the JSON itself can contain "=" (e.g. in descriptions), so lastIndexOf breaks.
    const json = contents.slice(contents.indexOf('= {') + 1).replace(/;\s*$/, '');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function previousSnapshot() {
  const legacy = parseJsonFile(path.join(__dirname, '..', 'data', 'live.js'));
  if (legacy) return legacy;
  const catalogData = parseJsonFile(path.join(__dirname, '..', 'data', 'catalog.js'));
  const champions = {};
  for (const entry of catalogData?.catalog || []) {
    const record = parseJsonFile(path.join(__dirname, '..', 'data', 'champions', `${entry.slug}.js`));
    if (record) champions[entry.slug] = record;
  }
  return { generatedAt: catalogData?.generatedAt, catalog: catalogData?.catalog || [], champions };
}

function desktopVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8')).version || null; } catch { return null; }
}

// The overlay's side panel: the first skill order and the top 3 core builds (by pick rate, as on the website).
// Items are stored as ids, with names and an icon URL template shared by all champions.
const OVERLAY_BUILDS = 3;
const itemId = (item) => Number((item.image_url || '').match(/\/item\/(\d+)\.png/)?.[1]) || null;

function overlayExtras(champion, items) {
  const abilities = Object.fromEntries((champion.skills?.abilities || []).map((ability) => [ability.key, ability.name]));
  const skillOrder = (champion.skills?.orders?.[0] || []).map((key) => ({ key, name: abilities[key] || key }));
  const builds = [...(champion.items?.coreBuilds || [])].sort((a, b) => b.pick_rate - a.pick_rate).slice(0, OVERLAY_BUILDS).map((build) => {
    const ids = build.metaBuildItems.map((item) => { const id = itemId(item); if (id) items[id] = item.name; return id; }).filter(Boolean);
    // Raw rates: the overlay formats them with toFixed(1) like the website, so both show the same digits.
    return { items: ids, pick: build.pick_rate, win: build.win_rate, games: build.play ?? null };
  });
  return { skillOrder, builds };
}

// Compact index for the desktop overlay: every augment name once, and each champion's augments as indexes ordered by pick rate.
function overlayIndex(champions, catalog) {
  const augments = [...new Set(catalog.flatMap(({ slug }) => champions[slug].augments.map((augment) => augment.name)))].sort((a, b) => a.localeCompare(b));
  const indexOf = new Map(augments.map((name, index) => [name, index]));
  // Same ordering as the website (app.js): pick rate, with ties left in OP.GG's order, since rates are rounded to 0.01%.
  const pickRate = (augment) => Number(augment.pick_rate ?? augment.popular ?? 0);
  const byPickRate = (a, b) => pickRate(b) - pickRate(a);
  const items = {};
  const overlayChampions = Object.fromEntries(catalog.map(({ slug, name }) => [slug, {
    name,
    order: [...champions[slug].augments].sort(byPickRate).map((augment) => indexOf.get(augment.name)),
    ...overlayExtras(champions[slug], items),
  }]));
  const anyItem = catalog.flatMap(({ slug }) => champions[slug].items?.coreBuilds || []).flatMap((build) => build.metaBuildItems).find(itemId);
  const itemIcon = anyItem ? anyItem.image_url.replace(/\/item\/\d+\.png.*/, '/item/{id}.png') : null;
  return { generatedAt: new Date().toISOString(), latestAppVersion: desktopVersion(), augments, items, itemIcon, champions: overlayChampions };
}

async function championCatalog() {
  const versions = await (await fetch('https://ddragon.leagueoflegends.com/api/versions.json')).json();
  const response = await fetch(`https://ddragon.leagueoflegends.com/cdn/${versions[0]}/data/en_US/champion.json`);
  if (!response.ok) throw new Error(`Could not load champion catalog: ${response.status}`);
  const { data } = await response.json();
  return Object.values(data).map((champion) => ({ name: champion.name, slug: slugFor(champion.name) })).sort((a, b) => a.name.localeCompare(b.name));
}

async function mapWithConcurrency(values, limit, callback) {
  const results = [];
  let index = 0;
  async function worker() {
    while (index < values.length) {
      const value = values[index++];
      try { results.push(await callback(value)); } catch (error) { console.warn(`Skipped ${value.name}: ${error.message}`); }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

async function main() {
  // --overlay-only: rebuild data/overlay.json from the champion files already on disk, without fetching OP.GG.
  if (process.argv.includes('--overlay-only')) {
    const { catalog, champions } = previousSnapshot();
    fs.writeFileSync(path.join(__dirname, '..', 'data', 'overlay.json'), `${JSON.stringify(overlayIndex(champions, catalog.filter(({ slug }) => champions[slug])))}\n`);
    console.log('Rebuilt data/overlay.json');
    return;
  }
  const allChampions = process.argv.includes('--all');
  const requestedSlug = process.argv.find((value) => value.startsWith('--champion='))?.split('=')[1] || 'gangplank';
  const catalog = allChampions ? await championCatalog() : [{ name: requestedSlug[0].toUpperCase() + requestedSlug.slice(1), slug: requestedSlug }];
  const records = await mapWithConcurrency(catalog, allChampions ? 2 : 1, ({ slug, name }) => fetchChampion(slug, name));
  if (records.length === 0) throw new Error('No champion data was fetched; preserving the previous catalog.');
  const previous = previousSnapshot();
  const champions = { ...previous.champions, ...Object.fromEntries(records.map((record) => [slugFor(record.name), record])) };
  const outputCatalog = allChampions
    ? catalog.filter(({ slug }) => champions[slug])
    : [...(previous.catalog || []).filter(({ slug }) => slug !== catalog[0].slug), ...catalog].filter(({ slug }) => champions[slug]);
  const dataDirectory = path.join(__dirname, '..', 'data');
  const championDirectory = path.join(dataDirectory, 'champions');
  fs.mkdirSync(championDirectory, { recursive: true });
  for (const [slug, record] of Object.entries(champions)) {
    fs.writeFileSync(path.join(championDirectory, `${slug}.js`), `window.ARAM_CHAMPIONS = window.ARAM_CHAMPIONS || {}; window.ARAM_CHAMPIONS[${JSON.stringify(slug)}] = ${JSON.stringify(record)};\n`);
  }
  fs.writeFileSync(path.join(dataDirectory, 'catalog.js'), `window.ARAM_CATALOG = ${JSON.stringify({ generatedAt: new Date().toISOString(), catalog: outputCatalog })};\n`);
  fs.writeFileSync(path.join(dataDirectory, 'overlay.json'), `${JSON.stringify(overlayIndex(champions, outputCatalog))}\n`);
  const legacyFile = path.join(dataDirectory, 'live.js');
  if (fs.existsSync(legacyFile)) fs.unlinkSync(legacyFile);
  console.log(`Updated ${records.length}/${catalog.length} champions.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
