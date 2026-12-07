const $ = (s) => document.querySelector(s);
async function load() {
  const { voiceNotify = false, accounts = [] } = await chrome.storage.local.get(['voiceNotify', 'accounts']);
  $('#voiceNotify').checked = voiceNotify;
  const withRules = (Array.isArray(accounts) ? accounts : []).find((a) => a.statusRules);
  $('#rules').value = JSON.stringify((withRules && withRules.statusRules) || Thrio.DEFAULT_STATUS_RULES, null, 1);
  chrome.runtime.sendMessage({ type: 'get-health', all: true }).then((h) => {
    const seen = new Set();
    for (const v of Object.values(h || {})) for (const x of (v && v.distinct_raw_statuses) || []) seen.add(x);
    $('#seen').textContent = 'Raw statuses seen on your tenants: ' + ([...seen].join(', ') || '(none yet)');
  });
}
$('#voiceNotify').addEventListener('change', (e) => chrome.storage.local.set({ voiceNotify: e.target.checked }));
$('#resetRules').addEventListener('click', () => { $('#rules').value = JSON.stringify(Thrio.DEFAULT_STATUS_RULES, null, 1); });
$('#saveRules').addEventListener('click', async () => {
  let rules;
  try { rules = JSON.parse($('#rules').value); if (!Array.isArray(rules)) throw 0; } catch { alert('Rules must be a JSON array of {match:[...], state:"..."}'); return; }
  const { accounts = [] } = await chrome.storage.local.get('accounts');
  for (const a of (Array.isArray(accounts) ? accounts : [])) a.statusRules = rules;   // same mapping for every account
  await chrome.storage.local.set({ accounts });
  alert('Saved. The engines restart with the new mapping.');
});
$('#openPanel').addEventListener('click', async () => { const w = await chrome.windows.getCurrent(); chrome.sidePanel.open({ windowId: w.id }); });
load();
