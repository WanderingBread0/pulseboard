/* End-to-end test: drives index.html in headless Chrome.
   Run:  cd test && npm install && node e2e.js
   Requires Chrome/Chromium; set CHROME env var to override the binary path. */
const path = require('path');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1440,1000']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });

  const problems = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(`console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => problems.push('pageerror: ' + e.message));

  const url = 'file://' + path.resolve(__dirname, '..', 'index.html');
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const check = async (name, fn) => {
    try { const r = await fn(); console.log(`PASS  ${name}${r ? ' — ' + r : ''}`); }
    catch (e) { console.log(`FAIL  ${name} — ${e.message}`); problems.push(`${name}: ${e.message}`); }
  };

  // 1. wizard shows on first run
  await check('wizard opens on first run', async () => {
    const open = await page.$eval('#wizard', el => el.classList.contains('open'));
    if (!open) throw new Error('wizard not open');
  });

  // 2. complete wizard: custom org + preset + custom units, load sample
  await check('wizard completes with sample data', async () => {
    await page.type('#wiz-org', 'Acme Facilities');
    await page.click('#wiz-presets .preset[data-s="Store"]');
    await page.click('#wiz-next');
    await page.$eval('#wiz-units', el => el.value = 'Downtown\nUptown\nWestside');
    await page.click('#wiz-next');
    await page.click('#wiz-sample');
    await sleep(400);
    const open = await page.$eval('#wizard', el => el.classList.contains('open'));
    if (open) throw new Error('wizard still open');
    const org = await page.$eval('#org-name', el => el.textContent);
    if (org !== 'Acme Facilities') throw new Error('org name not applied: ' + org);
    const th = await page.$eval('#page-inspections thead th.u-sing', el => el.textContent);
    if (th !== 'Store') throw new Error('unit label not propagated: ' + th);
  });

  // 3. overview rendered with tiles + charts
  await check('overview tiles & charts render', async () => {
    const tiles = await page.$$eval('#kpi-row .tile', els => els.length);
    if (tiles < 4) throw new Error('only ' + tiles + ' tiles');
    const alive = await page.evaluate(() => Object.keys(charts).length);
    return `${tiles} tiles, ${alive} live charts`;
  });

  // 4. navigate every page
  for (const pid of ['analytics', 'inspections', 'defects', 'tasks', 'data', 'settings', 'overview']) {
    await check(`navigate → ${pid}`, async () => {
      await page.click(`.nav-item[data-page="${pid}"]`);
      await sleep(250);
      const active = await page.$eval(`#page-${pid}`, el => el.classList.contains('active'));
      if (!active) throw new Error('page not active');
    });
  }

  // 5. log an inspection through the real form
  await check('log inspection via form', async () => {
    await page.click('.nav-item[data-page="inspections"]');
    await sleep(200);
    const before = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_inspections_v1')).length);
    await page.click('#btn-insp-new');
    await page.$eval('#insp-unit', el => el.value = 'Downtown');
    await page.$eval('#insp-area', el => el.value = 'Lobby');
    await page.$eval('#insp-inspector', el => el.value = 'Orion');
    await page.$eval('#insp-notes', el => el.value = 'e2e test entry');
    await page.click('#btn-insp-save');
    await sleep(250);
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_inspections_v1')).length);
    if (after !== before + 1) throw new Error(`count ${before} → ${after}`);
    const rowText = await page.$eval('#insp-tbody tr', el => el.textContent);
    if (!rowText.includes('e2e test entry')) throw new Error('new row not first in table');
  });

  // 6. report a defect, then resolve it from the table
  await check('report defect + resolve from table', async () => {
    await page.click('.nav-item[data-page="defects"]');
    await sleep(200);
    await page.click('#btn-def-new');
    await page.$eval('#def-unit', el => el.value = 'Uptown');
    await page.$eval('#def-category', el => el.value = 'Lighting');
    await page.click('#pri-high + label');
    await page.$eval('#def-notes', el => el.value = 'e2e defect');
    await page.click('#btn-def-save');
    await sleep(250);
    const d = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_defects_v1')).find(x => x.notes === 'e2e defect'));
    if (!d) throw new Error('defect not saved');
    if (d.priority !== 'High') throw new Error('priority radio not captured: ' + d.priority);
    await page.evaluate(() => {
      const sel = document.querySelector('#def-tbody select[data-act="status"]');
      sel.value = 'Resolved';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(200);
    const d2 = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_defects_v1')).find(x => x.notes === 'e2e defect'));
    if (d2.status !== 'Resolved' || !d2.resolved) throw new Error('resolve did not stamp date');
    const cats = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_config_v1')).categories);
    if (!cats.includes('Lighting')) throw new Error('category not auto-learned');
  });

  // 7. task: add + mark done rolls due date forward
  await check('task add + done rolls due date', async () => {
    await page.click('.nav-item[data-page="tasks"]');
    await sleep(200);
    await page.click('#btn-task-new');
    await page.$eval('#task-name', el => el.value = 'e2e weekly walk');
    await page.$eval('#task-unit', el => el.value = 'Westside');
    await page.click('#btn-task-save');
    await sleep(200);
    const t = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_tasks_v1')).find(x => x.name === 'e2e weekly walk'));
    if (!t) throw new Error('task not saved');
    await page.evaluate(id => {
      const sel = document.querySelector(`#task-list select[data-id="${id}"]`);
      sel.value = 'Done';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, t.id);
    await sleep(200);
    const t2 = await page.evaluate(id => JSON.parse(localStorage.getItem('pb_tasks_v1')).find(x => x.id === id), t.id);
    if (t2.status !== 'Scheduled') throw new Error('weekly task should reschedule, got ' + t2.status);
    if (!(t2.due > t.due)) throw new Error(`due did not advance: ${t.due} → ${t2.due}`);
    return `${t.due} → ${t2.due}`;
  });

  // 8. settings: rename unit label and verify propagation
  await check('settings rename propagates', async () => {
    await page.click('.nav-item[data-page="settings"]');
    await sleep(200);
    await page.$eval('#set-sing', el => el.value = 'Location');
    await page.$eval('#set-plur', el => el.value = 'Locations');
    await page.click('#btn-save-settings');
    await sleep(200);
    const th = await page.$eval('#page-defects thead th.u-sing', el => el.textContent);
    if (th !== 'Location') throw new Error('label did not propagate: ' + th);
  });

  // 9. custom KPI shows on overview with prefix currency
  await check('custom KPI tile appears', async () => {
    await page.click('#btn-add-kpi');
    await sleep(100);
    await page.$eval('#kpi-editor [data-kf="label"]', el => el.value = 'Cost per sq ft');
    await page.$eval('#kpi-editor [data-kf="value"]', el => el.value = '1.84');
    await page.$eval('#kpi-editor [data-kf="suffix"]', el => el.value = '$');
    await page.$eval('#kpi-editor [data-kf="target"]', el => el.value = '2.00');
    await page.select('#kpi-editor select[data-kf="dir"]', 'down');
    await page.click('#btn-save-kpis');
    await sleep(150);
    await page.click('.nav-item[data-page="overview"]');
    await sleep(300);
    const txt = await page.$eval('#kpi-row', el => el.textContent);
    if (!txt.includes('Cost per sq ft')) throw new Error('custom tile missing');
    if (!txt.includes('$1.84')) throw new Error('currency should prefix: ' + txt.slice(-120));
    if (!txt.includes('✓')) throw new Error('target check missing');
  });

  // 10. analytics numbers are sane
  await check('analytics computes sigma/DPMO/control', async () => {
    await page.click('.nav-item[data-page="analytics"]');
    await sleep(300);
    const sigma = await page.$eval('#an-sigma', el => el.textContent);
    if (!/^\d\.\d{2}σ$/.test(sigma)) throw new Error('sigma looks wrong: ' + sigma);
    const note = await page.$eval('#an-control-note', el => el.textContent);
    if (!note.includes('mean')) throw new Error('control note empty');
    return sigma + ' | ' + note.slice(0, 60);
  });

  // 11. persistence across reload
  await check('data survives reload', async () => {
    await page.reload({ waitUntil: 'networkidle0' });
    await sleep(400);
    const wizOpen = await page.$eval('#wizard', el => el.classList.contains('open'));
    if (wizOpen) throw new Error('wizard reopened after setup');
    const org = await page.$eval('#org-name', el => el.textContent);
    if (org !== 'Acme Facilities') throw new Error('org lost');
    const n = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_inspections_v1')).length);
    if (n < 90) throw new Error('records lost: ' + n);
    return n + ' inspections intact';
  });

  // 12. export payload shape
  await check('export payload shape', async () => {
    const payload = await page.evaluate(() => ({
      config: CFG, inspections: getInspections(), defects: getDefects(), tasks: getTasks()
    }));
    if (!payload.config.setupDone) throw new Error('config missing');
    if (!payload.inspections.length) throw new Error('no inspections in export');
  });

  // 13. bumpDue clamps month-end instead of overflowing
  await check('bumpDue month-end clamp', async () => {
    const r = await page.evaluate(() => [
      bumpDue('2026-01-31', 'Monthly'), bumpDue('2026-11-30', 'Quarterly'),
      bumpDue('2026-03-31', 'Monthly'), bumpDue('2026-02-28', 'Daily')]);
    const want = ['2026-02-28', '2027-02-28', '2026-04-30', '2026-03-01'];
    if (JSON.stringify(r) !== JSON.stringify(want)) throw new Error(`got ${r}`);
    return r.join(', ');
  });

  // 14. sanitizers neutralize hostile/malformed backups
  await check('import sanitizers', async () => {
    const r = await page.evaluate(() => {
      const insp = sanitizeInspections([{ id: '"><img src=x>', date: 20260101, score: 'abc', notes: 5 }, null, 'junk']);
      const cfg = sanitizeConfig({ units: 'HQ', passThreshold: '<img src=x onerror=alert(1)>', kpis: { a: 1 } });
      return { n: insp.length, id: insp[0].id, date: insp[0].date, score: insp[0].score,
               units: Array.isArray(cfg.units), pass: cfg.passThreshold, kpis: Array.isArray(cfg.kpis) };
    });
    if (r.n !== 1) throw new Error('junk rows not dropped: ' + r.n);
    if (!/^[A-Za-z0-9_-]+$/.test(r.id)) throw new Error('hostile id kept: ' + r.id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new Error('bad date kept: ' + r.date);
    if (r.score !== 0) throw new Error('NaN score kept: ' + r.score);
    if (!r.units || !r.kpis) throw new Error('wrong-typed config fields kept');
    if (r.pass !== 85) throw new Error('threshold not coerced: ' + r.pass);
  });

  // 15. monthSeq fills gap months
  await check('monthSeq fills zero months', async () => {
    const r = await page.evaluate(() => monthSeq(['2026-01', '2026-03']));
    if (!r.includes('2026-02')) throw new Error('gap month missing: ' + r);
  });

  // 16. KPI editor keeps half-typed rows on +Add KPI
  await check('KPI editor keeps in-progress rows', async () => {
    await page.click('.nav-item[data-page="settings"]');
    await sleep(200);
    await page.click('#btn-add-kpi');
    await sleep(100);
    await page.evaluate(() => {
      const rows = document.querySelectorAll('#kpi-editor [data-kf="value"]');
      rows[rows.length - 1].value = '42';
    });
    await page.click('#btn-add-kpi');
    await sleep(100);
    const vals = await page.$$eval('#kpi-editor [data-kf="value"]', els => els.map(e => e.value));
    if (!vals.includes('42')) throw new Error('half-typed row erased: ' + JSON.stringify(vals));
    await page.evaluate(() => { // cleanup the scratch rows
      collectKpisFromEditor();
      CFG.kpis = CFG.kpis.filter(k => k.label);
      saveConfig();
    });
  });

  // 17. saving with different casing canonicalizes to the learned value
  await check('unit casing canonicalized', async () => {
    await page.click('.nav-item[data-page="inspections"]');
    await sleep(200);
    await page.click('#btn-insp-new');
    await page.$eval('#insp-unit', el => el.value = 'dOwNtOwN');
    await page.click('#btn-insp-save');
    await sleep(200);
    const units = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('pb_inspections_v1')).map(r => r.unit).filter(u => u.toLowerCase() === 'downtown'));
    if (units.some(u => u !== 'Downtown')) throw new Error('casing not canonicalized: ' + JSON.stringify([...new Set(units)]));
  });

  // 18. delete-while-editing cannot resurrect the record
  await check('delete clears open edit form', async () => {
    const first = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_inspections_v1')).length);
    await page.click('#insp-tbody [data-act="edit"]');
    await sleep(150);
    page.once('dialog', d => d.accept());
    await page.click('#insp-tbody [data-act="del"]');
    await sleep(200);
    const open = await page.$eval('#insp-form-card', el => el.classList.contains('open'));
    if (open) throw new Error('edit form still open after deleting its record');
    const n = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_inspections_v1')).length);
    if (n !== first - 1) throw new Error(`count ${first} → ${n}`);
  });

  // 19. attach a photo to a defect: compressed into IDB, badge + lightbox work
  await check('defect photo attach + lightbox', async () => {
    const fs = require('fs');
    const tmpPng = path.join(__dirname, '.tmp-photo.png');
    // 1x1 red pixel PNG
    fs.writeFileSync(tmpPng, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    await page.click('.nav-item[data-page="defects"]');
    await sleep(200);
    await page.click('#btn-def-new');
    await page.$eval('#def-unit', el => el.value = 'Uptown');
    await page.$eval('#def-notes', el => el.value = 'photo defect');
    const input = await page.$('#def-photo-input');
    await input.uploadFile(tmpPng);
    await sleep(600);
    const thumbs = await page.$$eval('#def-photo-strip .photo-thumb', els => els.length);
    if (thumbs !== 1) throw new Error('thumbnail not rendered: ' + thumbs);
    await page.click('#btn-def-save');
    await sleep(300);
    const res = await page.evaluate(async () => {
      const d = JSON.parse(localStorage.getItem('pb_defects_v1')).find(x => x.notes === 'photo defect');
      if (!d || !d.photos || d.photos.length !== 1) return 'record photos wrong: ' + JSON.stringify(d && d.photos);
      const p = await photoGet(d.photos[0]);
      if (!p || !p.data.startsWith('data:image/jpeg')) return 'photo not in IDB';
      return 'OK';
    });
    if (res !== 'OK') throw new Error(res);
    const badge = await page.$eval('#def-tbody', el => el.textContent.includes('📷1'));
    if (!badge) throw new Error('photo badge missing in table');
    await page.click('#def-tbody [data-act="photos"]');
    await sleep(400);
    const imgs = await page.$$eval('#lightbox img', els => els.length);
    if (imgs !== 1) throw new Error('lightbox images: ' + imgs);
    await page.click('#lightbox-close');
    fs.unlinkSync(tmpPng);
  });

  // 20. photo settings roundtrip + backup payload carries photos
  await check('photo settings + backup includes photos', async () => {
    await page.click('.nav-item[data-page="settings"]');
    await sleep(200);
    await page.$eval('#set-photo-max', el => el.value = '2');
    await page.click('#btn-save-settings');
    await sleep(150);
    const max = await page.evaluate(() => JSON.parse(localStorage.getItem('pb_config_v1')).photoMax);
    if (max !== 2) throw new Error('photoMax not saved: ' + max);
    const nPhotos = await page.evaluate(async () => {
      const inspections = getInspections(), defects = getDefects();
      const used = new Set();
      inspections.concat(defects).forEach(r => (r.photos || []).forEach(id => used.add(id)));
      const all = await photoAll();
      return all.filter(p => used.has(p.id)).length;
    });
    if (nPhotos !== 1) throw new Error('export would carry ' + nPhotos + ' photos, want 1');
  });

  // 21. drill-down: Overview "Open defects" tile → Defects page
  await check('tile drill: open defects → defects page', async () => {
    await page.click('.nav-item[data-page="overview"]');
    await sleep(300);
    const tile = await page.evaluateHandle(() => {
      return [...document.querySelectorAll('#kpi-row .tile.clickable')]
        .find(t => t.textContent.includes('Open defects'));
    });
    await tile.asElement().click();
    await sleep(300);
    const active = await page.$eval('#page-defects', el => el.classList.contains('active'));
    if (!active) throw new Error('did not land on defects page');
  });

  // 22. drill-down: priority donut slice → Defects filtered by that priority
  await check('chart drill: priority donut → filtered defects', async () => {
    await page.click('.nav-item[data-page="overview"]');
    await sleep(350);
    // invoke the chart's onClick the way Chart.js would, with a synthetic element
    const applied = await page.evaluate(() => {
      const ch = charts['ov-pri'];
      if (!ch) return 'no chart';
      ch.options.onClick(null, [{ index: 0, datasetIndex: 0 }], ch); // index 0 = High
      return document.getElementById('def-f-priority').value;
    });
    if (applied !== 'High') throw new Error('priority filter not applied: ' + applied);
    const active = await page.$eval('#page-defects', el => el.classList.contains('active'));
    if (!active) throw new Error('not on defects page');
    // every visible row should be High priority
    const allHigh = await page.$$eval('#def-tbody tr', trs =>
      trs.every(tr => tr.textContent.includes('High') || tr.children.length < 4));
    if (!allHigh) throw new Error('rows not filtered to High');
  });

  // 23. drill-down: Pareto category bar → Defects filtered by category
  await check('chart drill: pareto category → filtered defects', async () => {
    await page.click('.nav-item[data-page="overview"]');
    await sleep(350);
    const res = await page.evaluate(() => {
      const ch = charts['ov-pareto'];
      if (!ch) return { err: 'no chart' };
      const cat = ch.data.labels[0];
      ch.options.onClick(null, [{ index: 0, datasetIndex: 1 }], ch);
      return { cat, applied: document.getElementById('def-f-category').value };
    });
    if (res.err) throw new Error(res.err);
    if (res.applied !== res.cat) throw new Error(`category filter ${res.applied} !== clicked ${res.cat}`);
  });

  // 24. drill-down: recent-activity row opens that record's edit form
  await check('activity row opens its record', async () => {
    await page.click('.nav-item[data-page="overview"]');
    await sleep(350);
    const row = await page.$('#ov-activity .act-row[data-id]');
    const kind = await page.evaluate(el => el.dataset.kind, row);
    await row.click();
    await sleep(300);
    const targetPage = kind === 'insp' ? 'inspections' : 'defects';
    const active = await page.$eval(`#page-${targetPage}`, el => el.classList.contains('active'));
    if (!active) throw new Error('did not navigate to ' + targetPage);
    const formOpen = await page.$eval(`#${kind === 'insp' ? 'insp' : 'def'}-form-card`, el => el.classList.contains('open'));
    if (!formOpen) throw new Error('record edit form did not open');
    // close it so later checks start clean
    await page.click(`#btn-${kind === 'insp' ? 'insp' : 'def'}-cancel`);
  });

  // 25. overdue repeating task marked done lands in the future, on its own cadence
  await check('overdue task rolls past today', async () => {
    const r = await page.evaluate(() => {
      const list = getTasks();
      const due = daysAgoStr(30);
      list.push({ id: 'e2eoverdue', name: 'e2e overdue', unit: '', due, freq: 'Weekly', status: 'Scheduled', assignee: '' });
      setTasks(list);
      setTaskStatus('e2eoverdue', 'Done');
      const t = getTasks().find(x => x.id === 'e2eoverdue');
      setTasks(getTasks().filter(x => x.id !== 'e2eoverdue'));
      return { due, next: t.due, today: todayStr(), gap: daysBetween(due, t.due) };
    });
    if (!(r.next > r.today)) throw new Error(`next due ${r.next} not after today ${r.today}`);
    if (r.gap % 7) throw new Error('lost weekly cadence: ' + r.gap + ' days');
    return `${r.due} → ${r.next}`;
  });

  // 26. removing a Settings chip keeps its records reachable through the filters
  await check('filters keep values removed from Settings', async () => {
    const opts = await page.evaluate(() => {
      CFG.units = CFG.units.filter(u => u !== 'Uptown'); saveConfig();
      navigate('defects');
      const o = [...document.querySelectorAll('#def-f-unit option')].map(x => x.value);
      learnValue('units', 'Uptown');
      return o;
    });
    if (!opts.includes('Uptown')) throw new Error('Uptown missing from filter: ' + opts);
  });

  // 27. tables say when they're capped and can show everything
  await check('table cap shows all on request', async () => {
    const r = await page.evaluate(() => {
      const list = getInspections();
      for (let k = 0; k < 150; k++) list.push({ id: 'cap' + k, date: daysAgoStr(400), unit: 'Downtown', area: '', inspector: '', score: 90, notes: 'cap filler', photos: [], created: 0 });
      setInspections(list);
      navigate('inspections');
      const before = document.querySelectorAll('#insp-tbody tr').length;
      const btn = document.querySelector('#insp-tbody [data-act="showall"]');
      if (!btn) return { err: 'no show-all button with ' + list.length + ' rows' };
      btn.click();
      const after = document.querySelectorAll('#insp-tbody tr').length;
      setInspections(getInspections().filter(x => !x.id.startsWith('cap')));
      return { before, after, total: list.length };
    });
    if (r.err) throw new Error(r.err);
    if (r.before !== 201 || r.after !== r.total) throw new Error(JSON.stringify(r));
    return `${r.before - 1} → ${r.after} rows`;
  });

  // 28. date range limits inspections/defects but open defects stay current-state
  await check('date range filter', async () => {
    const r = await page.evaluate(() => {
      navigate('inspections');
      const all = getInspections().length;
      const sel = document.getElementById('range');
      sel.value = '30'; sel.dispatchEvent(new Event('change'));
      const s = computeStats();
      const want = getInspections().filter(x => x.date >= daysAgoStr(29)).length;
      const tileTxt = document.querySelector('#insp-stats .tile').textContent;
      const openAll = getDefects().filter(d => d.status !== 'Resolved').length;
      const stored = JSON.parse(localStorage.getItem('pb_view_v1')).range;
      sel.value = 'all'; sel.dispatchEvent(new Event('change'));
      return { all, n: s.inspCount, want, tileTxt, open: s.openDefects.length, openAll, stored,
               shown: getComputedStyle(document.getElementById('range-wrap')).display };
    });
    if (r.n !== r.want || r.n >= r.all) throw new Error(`range count ${r.n}, want ${r.want} of ${r.all}`);
    if (!r.tileTxt.includes('last 30 days')) throw new Error('tile not labelled: ' + r.tileTxt);
    if (r.open !== r.openAll) throw new Error('open defects should ignore the range');
    if (r.stored !== '30') throw new Error('range not remembered');
    if (r.shown === 'none') throw new Error('range picker hidden on inspections');
    return `${r.n} of ${r.all} inspections in last 30 days`;
  });

  // 29. defects text search
  await check('defects search box', async () => {
    const r = await page.evaluate(() => {
      drillToDefects({}); // clear filters left by earlier drill checks
      const q = document.getElementById('def-f-search');
      q.value = 'photo defect'; q.dispatchEvent(new Event('input'));
      const rows = [...document.querySelectorAll('#def-tbody tr')].map(tr => tr.textContent);
      q.value = ''; q.dispatchEvent(new Event('input'));
      return rows;
    });
    if (r.length !== 1 || !r[0].includes('photo defect')) throw new Error('search rows: ' + r.length);
  });

  // 30. backup reminder shows until a backup is downloaded
  await check('backup reminder', async () => {
    const r = await page.evaluate(async () => {
      localStorage.removeItem('pb_lastbackup_v1');
      navigate('overview');
      const before = document.getElementById('ov-backup').style.display;
      const msg = document.getElementById('ov-backup-msg').textContent;
      await exportJSON();
      const after = document.getElementById('ov-backup').style.display;
      localStorage.setItem('pb_lastbackup_v1', String(Date.now() - 20 * 86400000));
      renderers.overview();
      const stale = document.getElementById('ov-backup-msg').textContent;
      return { before, msg, after, stale };
    });
    if (r.before !== 'flex') throw new Error('reminder hidden with no backup');
    if (r.after !== 'none') throw new Error('reminder still shown after backup');
    if (!r.stale.includes('20 days')) throw new Error('stale message: ' + r.stale);
    return r.stale;
  });

  // 31. hosted copy: installable manifest + works offline via the service worker
  await check('installable + offline when hosted', async () => {
    const http = require('http'), fs = require('fs');
    const root = path.resolve(__dirname, '..');
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    const srv = http.createServer((req, res) => {
      let f = decodeURIComponent(req.url.split('?')[0]); if (f.endsWith('/')) f += 'index.html';
      const fp = path.join(root, f);
      if (!fp.startsWith(root) || !fs.existsSync(fp)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': types[path.extname(fp)] || 'application/octet-stream' });
      fs.createReadStream(fp).pipe(res);
    }).listen(0);
    const port = srv.address().port;
    const p2 = await browser.newPage();
    try {
      await p2.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle0' });
      await p2.evaluate(() => navigator.serviceWorker.ready);
      const manifest = await p2.$eval('link[rel="manifest"]', el => el.href).catch(() => null);
      if (!manifest) throw new Error('no manifest link when hosted');
      await p2.reload({ waitUntil: 'networkidle0' }); // let the SW populate its cache
      await p2.setOfflineMode(true);
      await p2.reload({ waitUntil: 'domcontentloaded' });
      await sleep(400);
      const ok = await p2.evaluate(() => typeof Chart !== 'undefined' && !!document.getElementById('page-overview'));
      if (!ok) throw new Error('app did not load offline');
      return 'loads offline';
    } finally {
      await p2.setOfflineMode(false).catch(() => {});
      await p2.close(); srv.close();
    }
  });

  // 32. rename a unit everywhere, then merge it into another
  await check('rename + merge list values', async () => {
    const r = await page.evaluate(() => {
      learnValue('units', 'Uptown');
      const count = v => getInspections().filter(x => x.unit === v).length + getDefects().filter(x => x.unit === v).length + getTasks().filter(x => x.unit === v).length;
      const before = count('Uptown');
      const n1 = renameValue('units', 'Uptown', 'Uptown Plaza');
      const afterRename = { old: count('Uptown'), neu: count('Uptown Plaza'), inList: CFG.units.includes('Uptown Plaza') && !CFG.units.includes('Uptown') };
      const dtBefore = count('Downtown');
      const n2 = renameValue('units', 'Uptown Plaza', 'downtown'); // case-insensitive merge
      return { before, n1, afterRename, n2, merged: count('Downtown'), want: dtBefore + afterRename.neu,
               gone: !CFG.units.includes('Uptown Plaza'), left: count('Uptown Plaza') };
    });
    if (r.n1 !== r.before || r.afterRename.old !== 0 || r.afterRename.neu !== r.before || !r.afterRename.inList) throw new Error('rename: ' + JSON.stringify(r));
    if (r.merged !== r.want || !r.gone || r.left !== 0) throw new Error('merge: ' + JSON.stringify(r));
    return `${r.n1} fields renamed, merged into Downtown`;
  });

  // 33. defect aging flags past-target defects and filters to them
  await check('defect aging + past-target filter', async () => {
    const r = await page.evaluate(() => {
      const list = getDefects();
      list.push({ id: 'agehi', date: daysAgoStr(5), unit: 'Downtown', category: 'Safety', priority: 'High', status: 'Open', assignee: '', notes: 'aging high', resolved: null, photos: [], created: 0 });
      list.push({ id: 'agelo', date: daysAgoStr(5), unit: 'Downtown', category: 'Safety', priority: 'Low', status: 'Open', assignee: '', notes: 'aging low', resolved: null, photos: [], created: 0 });
      setDefects(list);
      const hi = getDefects().find(d => d.id === 'agehi'), lo = getDefects().find(d => d.id === 'agelo');
      drillToDefects({ status: '__late' });
      const rows = [...document.querySelectorAll('#def-tbody tr')].map(tr => tr.textContent);
      const tileShown = (navigate('overview'), document.getElementById('kpi-row').textContent.includes('Defects past target'));
      setDefects(getDefects().filter(d => !d.id.startsWith('age')));
      return { hiLate: isPastTarget(hi), loLate: isPastTarget(lo), age: defectAge(hi),
               hasHi: rows.some(t => t.includes('aging high')), hasLo: rows.some(t => t.includes('aging low')), tileShown };
    });
    if (!r.hiLate || r.loLate || r.age !== 5) throw new Error(JSON.stringify(r));
    if (!r.hasHi || r.hasLo) throw new Error('past-target filter wrong: ' + JSON.stringify(r));
    if (!r.tileShown) throw new Error('overview tile missing');
  });

  // 34. task completion history: records on-time vs late, survives edits
  await check('task completion history', async () => {
    const r = await page.evaluate(() => {
      const list = getTasks();
      list.push({ id: 'hist1', name: 'hist late', unit: '', due: daysAgoStr(3), freq: 'Weekly', status: 'Scheduled', assignee: '', history: [] });
      list.push({ id: 'hist2', name: 'hist ontime', unit: '', due: daysAgoStr(-2), freq: 'One-time', status: 'Scheduled', assignee: '', history: [] });
      setTasks(list);
      setTaskStatus('hist1', 'Done'); setTaskStatus('hist2', 'Done');
      // edit hist1 through the form — history must survive
      navigate('tasks');
      openTaskForm(getTasks().find(t => t.id === 'hist1'));
      document.getElementById('task-name').value = 'hist late renamed';
      saveTask();
      const h1 = getTasks().find(t => t.id === 'hist1').history, h2 = getTasks().find(t => t.id === 'hist2').history;
      const s = computeStats();
      const tiles = document.getElementById('task-stats').textContent;
      setTasks(getTasks().filter(t => !t.id.startsWith('hist')));
      return { h1, h2, late: h1[0].done > h1[0].due, onTime: h2[0].done <= h2[0].due, tiles, comps: s.taskCompletions };
    });
    if (r.h1.length !== 1 || r.h2.length !== 1) throw new Error('history lost: ' + JSON.stringify(r));
    if (!r.late || !r.onTime) throw new Error('on-time logic wrong');
    if (!r.tiles.includes('Completed on time')) throw new Error('tile missing');
    return `${r.comps} completions tracked`;
  });

  // 35. printable report renders the summary + chart snapshots
  await check('printable report', async () => {
    const r = await page.evaluate(() => {
      window.print = () => {}; // no dialog in headless
      printReport();
      const el = document.getElementById('print-report');
      return { h1: el.querySelector('h1').textContent, tables: el.querySelectorAll('table').length,
               imgs: [...el.querySelectorAll('img')].filter(i => i.src.startsWith('data:image/png')).length };
    });
    if (!r.h1.includes('Acme Facilities')) throw new Error('title: ' + r.h1);
    if (r.tables < 2 || r.imgs !== 2) throw new Error(JSON.stringify(r));
    await page.emulateMediaType('print');
    const vis = await page.evaluate(() => ({ app: getComputedStyle(document.querySelector('.app')).display,
      rep: getComputedStyle(document.getElementById('print-report')).display }));
    if (process.env.SHOT_DIR) await page.pdf({ path: `${process.env.SHOT_DIR}/report.pdf`, format: 'Letter' });
    await page.emulateMediaType(null);
    if (vis.app !== 'none' || vis.rep !== 'block') throw new Error('print CSS: ' + JSON.stringify(vis));
    return `${r.tables} tables, ${r.imgs} charts`;
  });

  // 36. the desktop package version matches the app version
  await check('version in sync', async () => {
    const app = await page.evaluate(() => APP_VERSION);
    const pkg = require('../desktop/package.json').version;
    if (app !== pkg) throw new Error(`index.html ${app} vs desktop/package.json ${pkg}`);
    const sw = require('fs').readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    if (!sw.includes(`pulseboard-v${app}`)) throw new Error('sw.js cache name not bumped to ' + app);
    return app;
  });

  // screenshots for the README
  const shotDir = process.env.SHOT_DIR;
  if (shotDir) {
    for (const pid of ['overview', 'analytics', 'defects']) {
      await page.click(`.nav-item[data-page="${pid}"]`);
      await sleep(450);
      await page.screenshot({ path: `${shotDir}/${pid}.png` });
    }
  }

  console.log('\n--- problems (' + problems.length + ') ---');
  problems.forEach(p => console.log('  ' + p));
  await browser.close();
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR:', e); process.exit(2); });
