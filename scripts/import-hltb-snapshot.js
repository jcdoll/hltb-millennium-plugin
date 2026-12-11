import { rename, writeFile } from 'node:fs/promises';
import { downloadSnapshot } from '../shared/hltb-snapshot.js';

function luaString(value) {
  return '"' + value.replace(/[\x00-\x1f\x7f"\\]/g, character => {
    if (character === '"' || character === '\\') return '\\' + character;
    return '\\' + String(character.charCodeAt(0)).padStart(3, '0');
  }) + '"';
}

const { version, date, games } = await downloadSnapshot();
const lines = [
  '-- Generated from the signed DevLn737 HLTB snapshot. Do not edit.',
  '-- https://github.com/DevLn737/hltb-for-steam-unofficial',
  'local games = {}',
];
const gamesPerBlock = 4000;
let count = 0;
for (const [appId, game] of games) {
  if (!game.main && !game.extras && !game.completionist) continue;
  // LuaJIT limits constants per function. Keep the generated records in blocks.
  if (count % gamesPerBlock === 0) lines.push('do', '    local function fill()');
  const values = [game.id, luaString(game.title), game.main, game.extras, game.completionist];
  lines.push('        games["' + appId + '"] = { ' + values.join(', ') + ' }');
  count++;
  if (count % gamesPerBlock === 0) lines.push('    end', '    fill()', 'end');
}
if (count % gamesPerBlock !== 0) lines.push('    end', '    fill()', 'end');
lines.push('return { date = ' + luaString(date) + ', version = ' + luaString(version) + ', games = games }', '');
const output = new URL('../backend/hltb_snapshot_data.lua', import.meta.url);
const temporary = new URL(output.href + '.' + process.pid + '.tmp');
await writeFile(temporary, lines.join('\n'));
await rename(temporary, output);
console.log('Verified HLTB snapshot ' + version + ' (' + count + ' games with times)');
