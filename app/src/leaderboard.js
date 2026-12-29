import './pwa.js';
import { BACKEND_URL } from './backendUrl.js';
import { errorFromResponse, messageOf } from './errors.js';
import { formatUsdc } from './account.js';
import { sentence, shortAddress } from './ui.js';

function formatRatio(ratio) {
  return ratio === null ? '—' : `${(ratio * 100).toFixed(1)}%`;
}

// Built with createElement/textContent, not innerHTML — workerId is
// whatever a caller passed as GET /app/events's ?worker= param (no auth
// required for a non-address id, see workerAuth.js::requiresAuth), and
// this table is public and unauthenticated. Interpolating it into HTML
// would be a stored-XSS hole on the one page anyone can load with no
// session at all.
function renderRow(row, rank) {
  const tr = document.createElement('tr');

  const rankCell = document.createElement('td');
  rankCell.textContent = rank;

  const idCell = document.createElement('td');
  idCell.title = row.workerId;
  idCell.textContent = shortAddress(row.workerId);

  const ratioCell = document.createElement('td');
  const ratioSpan = document.createElement('span');
  ratioSpan.className = 'muted small';
  ratioSpan.textContent = `(${row.matched}/${row.totalAnswers})`;
  ratioCell.append(`${formatRatio(row.matchRatio)} `, ratioSpan);

  const totalCell = document.createElement('td');
  totalCell.textContent = row.totalAnswers;

  const stakeCell = document.createElement('td');
  stakeCell.textContent = `${formatUsdc(row.stake)} USDC`;

  tr.append(rankCell, idCell, ratioCell, totalCell, stakeCell);
  return tr;
}

function showMessage(tbody, text) {
  const cell = document.createElement('td');
  cell.colSpan = 5;
  cell.className = 'muted small';
  cell.textContent = text;
  const tr = document.createElement('tr');
  tr.append(cell);
  tbody.replaceChildren(tr);
}

const refresh = document.getElementById('btn-refresh');

async function loadLeaderboard() {
  const tbody = document.getElementById('leaderboard-body');
  refresh.disabled = true;
  showMessage(tbody, 'Loading…');
  try {
    const res = await fetch(`${BACKEND_URL}/leaderboard`);
    if (!res.ok) throw await errorFromResponse(res, 'the server returned an error');
    const { leaderboard } = await res.json();
    if (leaderboard.length === 0) showMessage(tbody, 'Nobody has answered enough questions to be ranked yet.');
    else tbody.replaceChildren(...leaderboard.map((row, i) => renderRow(row, i + 1)));
  } catch (err) {
    showMessage(tbody, sentence(`could not load the leaderboard: ${messageOf(err)}`));
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener('click', loadLeaderboard);
loadLeaderboard();
