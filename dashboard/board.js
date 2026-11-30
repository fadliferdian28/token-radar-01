(() => {
  const D = window.RADAR_DATA;
  const EP = D.econParams;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtUsd = (n) => {
    const a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e9) return sign + '$' + (a/1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a/1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + '$' + (a/1e3).toFixed(1) + 'K';
    return sign + '$' + a.toFixed(a < 10 ? 2 : 0);
  };
  const fmtNum = (n, d=2) => Number(n).toLocaleString('en-US', {minimumFractionDigits:d, maximumFractionDigits:d});
  const pct = (x, d=0) => (x*100).toFixed(d) + '%';
  const money = (n) => '$' + Math.round(n).toLocaleString('en-US');

  const deposits = EP.deposits;
  const shares = EP.shares;
  let deposit = EP.defaultDeposit;
  let share = EP.defaultShare;
  let horizonWeeks = EP.planWeeks;
  let stage = 'all';
  let verdictFilter = '';
  let watchOnly = false;
  let q = '';
  let sortKey = 'rank';
  const openPlans = new Set();

  function gasFor(chain){ return EP.gas[chain] ?? EP.gasFallback; }
  function econ(row, dep=deposit, sh=share, weeks=horizonWeeks) {
    const days = weeks * 7;
    const hours = 1.5 + 0.5 * weeks + 0.5 + 0.5;
    const slice = Math.min(dep / row.tvl_usd, EP.sliceCap);
    const expected = row.implied_value_usd * sh * slice;
    const fees = EP.txPerPlan * gasFor(row.chains[0] || 'Ethereum');
    const forgone = dep * EP.tbill * (days / 365);
    const dailyVol = EP.floatAtLaunch * row.implied_value_usd * EP.dailyTurnover;
    const slip = dailyVol > 0 ? EP.slipK * Math.sqrt(Math.max(0, expected) / dailyVol) : 0;
    const exit = Math.min(expected, expected * slip);
    const net = expected - fees - forgone - exit;
    const verdict = net > EP.farmLine ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
    return {slice, expected, fees, forgone, exit, net, perHour: net / hours, verdict, hours, days};
  }

  // Composite score 0-100: TVL fit 40, launch odds 35, risk 25 (lower risk -> higher).
  function riskSignals(r) {
    const chips = [];
    let penalty = 0;
    if (r.same_name_trades) { chips.push(['Parent recorded token','warn']); penalty += 30; }
    if (r.age_days !== null && r.age_days < 365) { chips.push(['Young <1y','warn']); penalty += 15; }
    if (r.category.includes('RWA') || r.category.includes('Real')) { chips.push(['RWA custody','warn']); penalty += 10; }
    if (r.category.includes('Lending') || r.category.includes('CDP')) { chips.push(['Liq. risk','']); penalty += 5; }
    if (r.chains.length > 1) { chips.push(['Multi-chain','']); }
    if (r.age_days !== null && r.age_days >= 1095) { chips.push(['Mature 3y+','']); penalty -= 10; }
    if (r.change_7d !== null && r.change_7d > 20) { chips.push(['Volatile 7d','warn']); penalty += 10; }
    if (r.watchlist) { chips.push(['Watchlist','']); }
    if (chips.length === 0) chips.push(['Low flags','']);
    const riskScore = Math.max(0, Math.min(100, 70 - penalty));
    return {chips: chips.slice(0,4), riskScore};
  }
  const maxImplied = Math.max(...D.rows.map(r => r.implied_value_usd));
  const maxOdds = Math.max(...D.rows.map(r => r.launch_odds));
  for (const r of D.rows) {
    const rs = riskSignals(r);
    r._risk = rs.riskScore;
    r._chips = rs.chips;
    const tvlFit = Math.max(0, Math.min(100, (Math.log10(r.implied_value_usd) / Math.log10(maxImplied)) * 100));
    const oddsScore = (r.launch_odds / maxOdds) * 100;
    r._score = Math.round(tvlFit * 0.40 + oddsScore * 0.35 + rs.riskScore * 0.25);
    r._scoreParts = { tvl: Math.round(tvlFit), odds: Math.round(oddsScore), risk: Math.round(rs.riskScore) };
  }

  function stageOf(r) {
    if (!r.watchlist && r.tvl_usd < D.floorUsd) return 'early';
    if (r.launch_odds >= 0.65) return 'near';
    if (!r.watchlist) return 'offlist';
    return 'notoken';
  }
  for (const r of D.rows) r._stage = stageOf(r);

  const stages = [
    ['all','All'], ['notoken','No-token'], ['early','Early'], ['near','Near-launch'], ['offlist','Off-list']
  ];
  function stageCount(key) { return key==='all' ? D.rows.length : D.rows.filter(r=>r._stage===key).length; }

  function renderKpis() {
    const vd = countVerdicts();
    const kpis = [
      [D.counts.total, `Protocols accounted for: ${D.counts.ranked} board + ${D.counts.trading} trading + ${D.counts.setAside} set aside`],
      [`${D.counts.watchCovered}/${D.counts.watchlist}`, 'Watchlist covered'],
      [`x${D.validation.loo.nested.median.toFixed(2)} / x${D.validation.walkForward.nested.pooled.median.toFixed(2)}`, 'LOO nested / Walk-forward nested'],
      [`${vd.FARM}/${vd.MARGINAL}/${vd.SKIP}`, 'Farm / Marginal / Skip @ current settings'],
      [D.odds.calibration.brier.toFixed(4), `Odds Brier (log-loss ${D.odds.calibration.logloss.toFixed(4)}, AUC ${D.odds.calibration.auc.toFixed(3)})`],
      [pct(D.validation.bands.p50,0)+' / '+pct(D.validation.bands.p80,0), 'Empirical P50 / P80 band coverage']
    ];
    $('#kpis').innerHTML = kpis.map(([v,l])=>`<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('');
  }

  function countVerdicts() {
    const c = {FARM:0,MARGINAL:0,SKIP:0};
    for (const r of D.rows) c[econ(r).verdict]++;
    return c;
  }

  function renderTabs() {
    $('#stage-tabs').innerHTML = stages.map(([k,label]) =>
      `<button class="tab ${stage===k?'on':''}" role="tab" aria-selected="${stage===k}" data-stage="${k}">${label} (${stageCount(k)})</button>`
    ).join('');
    $('#stage-tabs').querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
      stage = btn.dataset.stage; renderTabs(); renderBoard();
    }));
  }

  function filteredRows() {
    const qq = q.trim().toLowerCase();
    let rows = D.rows.filter(r => {
      if (stage !== 'all' && r._stage !== stage) return false;
      if (watchOnly && !r.watchlist) return false;
      const e = econ(r);
      if (verdictFilter && e.verdict !== verdictFilter) return false;
      if (qq && !(r.name.toLowerCase().includes(qq) || r.slug.toLowerCase().includes(qq))) return false;
      return true;
    });
    const cmp = {
      rank: (a,b)=>a.rank-b.rank,
      score: (a,b)=>b._score-a._score || a.rank-b.rank,
      implied: (a,b)=>b.implied_value_usd-a.implied_value_usd || a.rank-b.rank,
      odds: (a,b)=>b.launch_odds-a.launch_odds || a.rank-b.rank,
      net: (a,b)=>econ(b).net-econ(a).net || a.rank-b.rank,
      perhour: (a,b)=>econ(b).perHour-econ(a).perHour || a.rank-b.rank,
      tvl: (a,b)=>b.tvl_usd-a.tvl_usd || a.rank-b.rank,
    }[sortKey] || ((a,b)=>a.rank-b.rank);
    rows.sort(cmp);
    return rows;
  }

  function renderBoard() {
    const rows = filteredRows();
    $('#row-count').textContent = `${rows.length} rows`;
    const tb = $('#board-body');
    tb.innerHTML = rows.map(r => rowHtml(r)).join('');
    tb.querySelectorAll('[data-open]').forEach(el => el.addEventListener('click', (e) => {
      e.preventDefault();
      const slug = el.getAttribute('data-open');
      openDetail(slug);
    }));
    tb.querySelectorAll('[data-plan]').forEach(btn => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const slug = btn.getAttribute('data-plan');
      if (openPlans.has(slug)) openPlans.delete(slug); else openPlans.add(slug);
      renderBoard();
    }));
  }

  function rowHtml(r) {
    const e = econ(r);
    const planOpen = openPlans.has(r.slug);
    const chips = r._chips.map(([t,cls])=>`<span class="chip ${cls||''}">${esc(t)}</span>`).join('');
    const bars = `
      <div class="bars">
        <div class="bar"><span>TVL</span><i><b style="width:${r._scoreParts.tvl}%"></b></i><span>${r._scoreParts.tvl}</span></div>
        <div class="bar"><span>Odds</span><i><b style="width:${r._scoreParts.odds}%"></b></i><span>${r._scoreParts.odds}</span></div>
        <div class="bar risk"><span>Risk</span><i><b style="width:${r._scoreParts.risk}%"></b></i><span>${r._scoreParts.risk}</span></div>
      </div>`;
    const planRow = planOpen ? `<tr class="plan-row"><td colspan="13"><div class="plan-box"><b>Farm plan</b> <span class="dim">Net ${fmtUsd(e.net)} · ${fmtUsd(e.perHour)}/hr · deposit ${money(deposit)} · share ${pct(share,0)} · horizon ${horizonWeeks}w</span><ol>${farmStepsFor(r).map(s=>`<li>${esc(s)}</li>`).join('')}</ol></div></td></tr>` : '';
    return `<tr>
      <td class="num">${r.rank}</td>
      <td><a href="#detail=${encodeURIComponent(r.slug)}" data-open="${esc(r.slug)}" class="name">${esc(r.name)}</a><span class="slug">${esc(r.slug)}${r.watchlist?' · watchlist':''}</span></td>
      <td class="score"><div class="score-num">${r._score}</div>${bars}</td>
      <td>${esc(stageLabel(r._stage))}</td>
      <td class="num">${fmtUsd(r.tvl_usd)}</td>
      <td class="num">${fmtUsd(r.value_if_launches_usd)}</td>
      <td class="num">${pct(r.launch_odds,0)}</td>
      <td class="num">${fmtUsd(r.implied_value_usd)}</td>
      <td class="num">${fmtUsd(e.net)}</td>
      <td class="num">${fmtUsd(e.perHour)}</td>
      <td><span class="pill ${e.verdict}">${e.verdict}</span></td>
      <td><div class="chips">${chips}</div></td>
      <td><button class="plan-btn" data-plan="${esc(r.slug)}">${planOpen?'Hide':'Plan'}</button></td>
    </tr>${planRow}`;
  }

  function stageLabel(s){ return ({all:'All',notoken:'No-token',early:'Early',near:'Near-launch',offlist:'Off-list'})[s] || s; }

  function farmStepsFor(r) {
    // Recompute plan text for current settings but keep canonical structure.
    const e = econ(r);
    const chain = r.chains[0] || 'Ethereum';
    const dep = Math.round(deposit).toLocaleString('en-US');
    const sharePct = (share*100).toFixed(1).replace(/\.0$/,'');
    const ev = e.expected.toFixed(2), fee = e.fees.toFixed(2), forg = e.forgone.toFixed(2), ex = e.exit.toFixed(2);
    const net = e.net.toFixed(2);
    const netWord = e.net >= 0 ? `+$${net}` : `-$${Math.abs(e.net).toFixed(2)}`;
    const be = breakEven(r, share);
    const beLine = be === null ? `No deposit up to $100M breaks even at a ${sharePct}% drop share (forgone yield outgrows the capped slice).` : `Break-even deposit at ${sharePct}% share: $${be.toLocaleString('en-US')}.`;
    const tag = `COST: ~$${fee} gas on ${chain} over ${EP.txPerPlan} tx. TIME: ${e.hours.toFixed(1)} hours across ${horizonWeeks} weeks.`;
    const action = categoryAction(r.category);
    const risk = categoryRisk(r.category);
    return [
      `Day 1: set up a wallet on ${chain} and fund it with $${dep} plus gas. ${tag}`,
      `Day 1: ${action}. COST: gas included above. TIME: ~1 hour for the first position.`,
      `Days 2-${Math.floor(e.days/3)}: keep the position open and check it twice a week for health, rewards, and contract notices. COST: no extra gas. TIME: ~10 minutes per check.`,
      `Days ${Math.floor(e.days/3)+1}-${Math.floor(2*e.days/3)}: add one small follow-on action in the same protocol (a second deposit, stake, or governance vote) to deepen on-chain history. COST: ~1 tx gas. TIME: ~20 minutes.`,
      `Days ${Math.floor(2*e.days/3)+1}-${e.days-1}: hold through the final stretch; do not chase extra yield elsewhere. ${risk}. COST: $0. TIME: ~10 minutes per weekly check.`,
      `Day ${e.days}: if a token or points program is live, follow the official claim flow and record the claim tx hash. If nothing is live, exit the position and log the result. COST: ~1 tx gas. TIME: ~30 minutes.`,
      `Exit and accounting: expected drop $${ev} on a $${dep} deposit at ${sharePct}% share, minus $${fee} fees, $${forg} forgone T-bill yield, $${ex} exit slippage = ${netWord} net. ${beLine} COST: included. TIME: ~15 minutes.`,
      `Review rule: re-run this plan when TVL moves 20% or more, when the protocol announces a token, or at day ${e.days} — whichever comes first. ${tag}`
    ];
  }

  function categoryAction(cat){
    const m = {
      "Risk Curators":"deposit into the curator's vault and hold the vault share; the curator routes the capital for you",
      "Dexs":"add liquidity to the protocol's busiest stable pool and keep the position in range",
      "Onchain Capital Allocator":"deposit into the allocator's on-chain strategy and hold the share it issues",
      "RWA":"enter the protocol's tokenized real-world-asset offer and hold it until the next redemption window",
      "Lending":"lend an asset into the money market and leave the supply position open",
      "Yield":"enter the protocol's largest yield vault and hold the vault share while it compounds",
      "Derivatives":"take a small hedged position on the derivatives venue, sized so an adverse move cannot liquidate it",
      "Yield Aggregator":"enter the aggregator's auto-compounding vault and hold the share while it rotates across strategies",
      "Basis Trading":"enter the basis-strategy vault and hold the share through at least one full funding cycle",
      "Chain":"use the chain's flagship application with a small deposit and hold whatever position it creates",
      "Staking Pool":"stake through the pool and hold the staking receipt it returns",
      "Liquidity Manager":"enter the managed-liquidity vault and hold the share; the manager rebalances the range for you",
      "Leveraged Farming":"open a small leveraged farming position at the lowest leverage available; liquidation is real, keep it small",
      "Restaking":"restake through the protocol and hold the restaking receipt; the stake secures the services it points to",
      "Decentralized BTC":"deposit through the protocol's BTC product and hold the receipt token it issues",
    };
    return m[cat] || "use the protocol's main product with a small deposit and keep the position open through the plan window";
  }
  function categoryRisk(cat){
    const m = {
      "Dexs":"Impermanent loss: a big move in the pool's price ratio can leave a withdrawal worth less than holding the assets",
      "Lending":"Liquidation risk: borrowing against collateral can liquidate it on a price move; supplying alone avoids that",
      "RWA":"Custody risk: the real-world asset sits with a custodian, and redemption depends on them",
      "Yield":"Contract risk: the vault's code holds the deposit, and a bug or exploit can lose it",
    };
    return m[cat] || "Contract and market risk: the position can lose value or be exploited";
  }
  function breakEven(row, sh) {
    const netAt = (c) => econ(row, c, sh).net;
    let peak = -Infinity, peakAt = 1;
    for (let c = 1; c <= 1e8; c *= 1.5) { const v = netAt(c); if (v > peak) { peak = v; peakAt = c; } }
    if (peak <= 0) return null;
    let lo = 1, hi = peakAt;
    for (let i=0;i<60;i++){ const mid=(lo+hi)/2; if (netAt(mid)>=0) hi=mid; else lo=mid; }
    return Math.ceil(hi);
  }

  function renderSmartMoney() {
    const top = D.rows.map(r => ({r, e:econ(r)})).filter(x=>x.e.net>0).sort((a,b)=>b.e.perHour-a.e.perHour).slice(0,5);
    $('#smart-money').innerHTML = top.length ? top.map(({r,e}) =>
      `<div class="mini"><div><b>${esc(r.name)}</b><div class="dim">${esc(r.category)} · ${pct(r.launch_odds,0)} odds</div></div><div class="r">${fmtUsd(e.perHour)}/hr<br><span class="dim">${fmtUsd(e.net)} net</span></div></div>`
    ).join('') : '<div class="dim">No farm-positive rows at current settings. Increase deposit or drop share.</div>';
  }

  function renderMovers() {
    const catBase = new Map();
    for (const c of D.comparables) {
      const k = c.category || 'Uncategorized';
      const o = catBase.get(k) || {t:0,l:0}; o.t++; o.l += c.dated ? 0 : 0; catBase.set(k,o);
    }
    // base rate from odds.catEffects? Better: use global/category empirical token rate from data.
    const catRates = new Map();
    for (const ce of D.odds.catEffects) catRates.set(ce.category, ce.total ? ce.launched/ce.total : D.odds.globalRate);
    const movers = D.rows.map(r => {
      const base = catRates.get(r.category) ?? D.odds.globalRate;
      return {r, lift: r.launch_odds - base, base};
    }).sort((a,b)=>b.lift-a.lift).slice(0,4);
    const newest = D.rows.slice().sort((a,b)=>(b.age_days??1e9)-(a.age_days??1e9)).slice(0,0); // no listed_at in board rows except age_days; use age_days small => newer
    const recent = D.rows.filter(r=>r.age_days!==null).slice().sort((a,b)=>a.age_days-b.age_days).slice(0,4);
    const items = [];
    for (const m of movers.slice(0,3)) items.push(`<div class="mini"><div><b>${esc(m.r.name)}</b><div class="dim">Odds lift vs ${esc(m.r.category)}</div></div><div class="r">+${pct(m.lift,0)}<br><span class="dim">${pct(m.r.launch_odds,0)} vs ${pct(m.base,0)}</span></div></div>`);
    for (const r of recent.slice(0,2)) items.push(`<div class="mini"><div><b>${esc(r.name)}</b><div class="dim">Newer listing on snapshot</div></div><div class="r">${r.age_days}d<br><span class="dim">age</span></div></div>`);
    $('#movers').innerHTML = items.join('');
  }

  function openDetail(slug) {
    const r = D.rows.find(x=>x.slug===slug);
    if (!r) return;
    const e = econ(r);
    $('#detail').classList.remove('hidden');
    $('#detail-rank').textContent = `Rank #${r.rank} · ${stageLabel(r._stage)} · Score ${r._score}/100`;
    $('#detail-title').textContent = r.name;
    $('#detail-sub').textContent = `${r.slug} · ${r.category} · ${r.chains.join(', ')} · TVL ${fmtUsd(r.tvl_usd)}`;
    const comps = nearestComparables(r, 5);
    const sensRows = deposits.map(dep => `<tr><th>$${dep.toLocaleString('en-US')}</th>${shares.map(sh=>{const ne=econ(r,dep,sh).net;return `<td style="color:${ne>0?'var(--good)':ne<0?'var(--bad)':'var(--warn)'}">${fmtUsd(ne)}</td>`;}).join('')}</tr>`).join('');
    const plan = farmStepsFor(r);
    const dec = [
      ['TVL (snapshot)', fmtUsd(r.tvl_usd)],
      ['7d change', r.change_7d==null?'n/a':(r.change_7d>0?'+':'')+r.change_7d.toFixed(2)+'%'],
      ['Forward TVL (capped +/-20%)', fmtUsd(r.forward_tvl_usd)],
      ['Curve value', fmtUsd(r.curve_value_usd)],
      ['Family offset', `${r.family_offset>=0?'+':''}${r.family_offset.toFixed(3)} log10 (n=${r.family_n})`],
      ['Value if launches', fmtUsd(r.value_if_launches_usd)],
      ['Launch odds', pct(r.launch_odds,1)],
      ['Implied value', fmtUsd(r.implied_value_usd)],
    ];
    $('#detail-body').innerHTML = `
      <div class="card"><h3>Pricing decomposition</h3><div class="kv">${dec.map(([k,v])=>`<div class="k">${esc(k)}</div><div class="v">${esc(String(v))}</div>`).join('')}</div></div>
      <div class="card"><h3>Launch odds model</h3><div class="kv">
        <div class="k">Intercept</div><div class="v">${fmtNum(D.odds.intercept,4)}</div>
        <div class="k">Category effect</div><div class="v">${fmtNum(r.cat_effect,4)}</div>
        <div class="k">Age effect (${esc(r.age_bucket)})</div><div class="v">${fmtNum(r.age_effect,4)}</div>
        <div class="k">Logit</div><div class="v">${fmtNum(D.odds.intercept+r.cat_effect+r.age_effect,4)}</div>
        <div class="k">Typical wait</div><div class="v">${D.odds.typicalWaitDays} days</div>
        <div class="k">Rank range (P10-P90)</div><div class="v">#${r.rank_lo} - #${r.rank_hi}</div>
      </div></div>
      <div class="card"><h3>Sensitivity (net USD)</h3><table><thead><tr><th>Deposit \\ Share</th>${shares.map(s=>`<th>${pct(s,1)}</th>`).join('')}</tr></thead><tbody>${sensRows}</tbody></table></div>
      <div class="card"><h3>Economics @ current settings</h3><div class="kv">
        <div class="k">Expected drop</div><div class="v">${fmtUsd(e.expected)}</div>
        <div class="k">Fees</div><div class="v">${fmtUsd(e.fees)}</div>
        <div class="k">Forgone T-bill</div><div class="v">${fmtUsd(e.forgone)}</div>
        <div class="k">Exit cost</div><div class="v">${fmtUsd(e.exit)}</div>
        <div class="k">Net / $/hr</div><div class="v">${fmtUsd(e.net)} / ${fmtUsd(e.perHour)}</div>
        <div class="k">Break-even deposit</div><div class="v">${r.break_even_usd==null?'No break-even':money(r.break_even_usd)}</div>
        <div class="k">Review / exit</div><div class="v">Review at 20% TVL move, token announcement, or day ${e.days}; exit by plan rule.</div>
      </div></div>
      <div class="card" style="grid-column:1/-1"><h3>Farm plan</h3><p class="dim">Deposit ${money(deposit)} · Share ${pct(share,0)} · Horizon ${horizonWeeks} weeks · ${e.hours.toFixed(1)} hours</p><ol>${plan.map(s=>`<li>${esc(s)}</li>`).join('')}</ol></div>
      <div class="card"><h3>Nearest comparables</h3><table><thead><tr><th>Name</th><th>Cat</th><th>TVL</th><th>MCap</th></tr></thead><tbody>${comps.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(c.category)}</td><td>${fmtUsd(c.tvl)}</td><td>${fmtUsd(c.mcap)}</td></tr>`).join('')}</tbody></table></div>
      <div class="card"><h3>TVL & value chart</h3>${detailChart(r, comps)}</div>
    `;
    $('#detail').scrollIntoView({behavior:'smooth', block:'start'});
  }

  function nearestComparables(row, n) {
    return D.comparables.map(c => ({c, d: Math.abs(Math.log10(c.tvl/row.tvl_usd)) + (c.category===row.category?0:1)}))
      .sort((a,b)=>a.d-b.d || a.c.slug.localeCompare(b.c.slug)).slice(0,n).map(x=>x.c);
  }

  function detailChart(r, comps) {
    const pts = comps.map(c => ({x:Math.log10(c.tvl), y:Math.log10(c.mcap), name:c.name, kind:'comp'}));
    pts.push({x:Math.log10(r.tvl_usd), y:Math.log10(r.implied_value_usd), name:r.name, kind:'row'});
    const xs = pts.map(p=>p.x), ys = pts.map(p=>p.y);
    const minX=Math.min(...xs)-0.2, maxX=Math.max(...xs)+0.2, minY=Math.min(...ys)-0.2, maxY=Math.max(...ys)+0.2;
    const W=520,H=280,pad=36;
    const sx=x=>pad+(x-minX)/(maxX-minX)*(W-pad-10);
    const sy=y=>H-pad-(y-minY)/(maxY-minY)*(H-pad-10);
    const line=[];
    for(let i=0;i<=40;i++){const x=minX+(maxX-minX)*i/40; const y=D.fit.intercept+D.fit.slope*x; line.push(`${sx(x)},${sy(y)}`);}
    const dots = pts.map(p=>`<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="${p.kind==='row'?5:3.5}" fill="${p.kind==='row'?'#b3261e':'#1b6b93'}"><title>${esc(p.name)}</title></circle>`).join('');
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="TVL vs value chart"><line x1="${pad}" y1="${H-pad}" x2="${W-10}" y2="${H-pad}" stroke="#c8d4e0"/><line x1="${pad}" y1="10" x2="${pad}" y2="${H-pad}" stroke="#c8d4e0"/><polyline points="${line.join(' ')}" fill="none" stroke="#173a5e" stroke-width="2"/>${dots}<text x="${pad}" y="20" font-size="11" fill="#5d6b82">log10 cap</text><text x="${W-80}" y="${H-10}" font-size="11" fill="#5d6b82">log10 TVL</text></svg>`;
  }

  function renderEvidence() {
    const v = D.validation;
    const o = D.odds.calibration;
    const headRows = [
      ['LOO (nested)', `x${v.loo.nested.median.toFixed(2)}`, 'kept'],
      ['LOO (flat, tuning optimistic)', `x${v.loo.flat.median.toFixed(2)}`, 'reported'],
      ['LOO fair all comps', `x${v.looFair.median.toFixed(2)}`, 'reported'],
      ['Walk-forward pooled (nested)', `x${v.walkForward.nested.pooled.median.toFixed(2)}`, 'kept'],
      ['Walk-forward (flat)', `x${v.walkForward.flat.median.toFixed(2)}`, 'reported'],
      ['Time split nested', `x${v.timeSplit.nested.median.toFixed(2)}`, 'reported'],
      ['Leave-one-category-out', `x${v.loco.pooled.median.toFixed(2)}`, 'reported'],
      ['Band P50 / P80', `${pct(v.bands.p50,0)} / ${pct(v.bands.p80,0)}`, 'reported'],
    ];
    const wf = v.walkForward.nested.origins.map(o => `<tr><td>${o.year}</td><td>${o.trainN}</td><td>${o.testN}</td><td>${o.tunedK ?? '-'}</td><td>${o.median==null?'-':'x'+o.median.toFixed(2)}</td></tr>`).join('');
    const ab = v.ablation.map(a => `<tr><td>${esc(a.step)}</td><td>${a.loo==null?'-':'x'+a.loo.toFixed(2)}</td><td>${a.wf==null?'-':'x'+a.wf.toFixed(2)}</td><td>${esc(a.note)}</td></tr>`).join('');
    const cal = o.curve.map(b => `<tr><td>${b.bin}</td><td>${b.n}</td><td>${pct(b.pred,1)}</td><td>${pct(b.obs,1)}</td></tr>`).join('');
    const loco = v.loco.perCategory.slice(0,10).map(c => `<tr><td>${esc(c.category)}</td><td>${c.n}</td><td>x${c.miss.toFixed(2)}</td></tr>`).join('');
    $('#evidence-body').innerHTML = `
      <div class="ev"><h3>Value miss per term (LOO vs walk-forward)</h3><table><thead><tr><th>Check</th><th>Value</th><th>Status</th></tr></thead><tbody>${headRows.map(r=>`<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>
      <p class="dim" style="margin-top:8px">Ablation</p><table><thead><tr><th>Step</th><th>LOO</th><th>WF</th><th>Note</th></tr></thead><tbody>${ab}</tbody></table></div>
      <div class="ev"><h3>Token odds calibration (cross-fitted)</h3><table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>
        <tr><td>Brier</td><td>${o.brier.toFixed(4)}</td></tr><tr><td>Log-loss</td><td>${o.logloss.toFixed(4)}</td></tr><tr><td>AUC</td><td>${o.auc.toFixed(3)}</td></tr><tr><td>ECE</td><td>${o.ece.toFixed(4)}</td></tr>
      </tbody></table><p class="dim" style="margin-top:8px">Calibration bins</p><table><thead><tr><th>Bin</th><th>N</th><th>Pred</th><th>Obs</th></tr></thead><tbody>${cal}</tbody></table></div>
      <div class="ev"><h3>Walk-forward per origin</h3><table><thead><tr><th>Origin</th><th>Train</th><th>Test</th><th>k</th><th>Median miss</th></tr></thead><tbody>${wf}</tbody></table><p class="dim" style="margin-top:8px">5 yearly origins (4 scored); 2021 has too few training comps to fit, disclosed.</p></div>
      <div class="ev"><h3>Leave-one-category-out / range honesty</h3><table><thead><tr><th>Category</th><th>N</th><th>Miss</th></tr></thead><tbody>${loco}</tbody></table>
      <p class="dim" style="margin-top:8px">Range honesty: empirical P50 ${pct(v.bands.p50,0)} at x${v.bands.halfWidth50x.toFixed(2)}, P80 ${pct(v.bands.p80,0)} at x${v.bands.halfWidth80x.toFixed(2)}. LOO-based band, reported honestly.</p></div>`;
    renderScatter();
  }

  function renderScatter() {
    const comps = D.comparables.filter(c=>c.dated);
    const xs = comps.map(c=>Math.log10(c.tvl));
    const ys = comps.map(c=>Math.log10(c.mcap));
    const minX=Math.min(...xs)-0.2, maxX=Math.max(...xs)+0.3;
    const minY=Math.min(...ys, ...D.rows.map(r=>Math.log10(Math.max(1,r.implied_value_usd))))-0.3;
    const maxY=Math.max(...ys, ...D.rows.map(r=>Math.log10(Math.max(1,r.implied_value_usd))))+0.3;
    const W=980,H=360,pad=44;
    const sx=x=>pad+(x-minX)/(maxX-minX)*(W-pad-10);
    const sy=y=>H-pad-(y-minY)/(maxY-minY)*(H-pad-10);
    const bandTop=[], bandBot=[], line=[];
    for(let i=0;i<=60;i++){
      const x=minX+(maxX-minX)*i/60; const y=D.fit.intercept+D.fit.slope*x;
      line.push(`${sx(x)},${sy(y)}`);
      bandTop.push(`${sx(x)},${sy(y+Math.log10(D.validation.bands.halfWidth80x))}`);
      bandBot.unshift(`${sx(x)},${sy(-Math.log10(D.validation.bands.halfWidth80x)+y*2-y)}`);
    }
    // fix bot properly
    const bot2=[];
    for(let i=60;i>=0;i--){const x=minX+(maxX-minX)*i/60; const y=D.fit.intercept+D.fit.slope*x; bot2.push(`${sx(x)},${sy(y-Math.log10(D.validation.bands.halfWidth80x))}`);}
    const poly = `<polygon points="${bandTop.concat(bot2).join(' ')}" fill="#dceef7" opacity="0.8"/>`;
    const dots = comps.map(c=>`<circle cx="${sx(Math.log10(c.tvl)).toFixed(1)}" cy="${sy(Math.log10(c.mcap)).toFixed(1)}" r="2.8" fill="#1b6b93" opacity="0.55"><title>${esc(c.name)}</title></circle>`).join('');
    const boardDots = D.rows.filter(r=>r.rank<=40).map(r=>`<circle cx="${sx(Math.log10(r.tvl_usd)).toFixed(1)}" cy="${sy(Math.log10(Math.max(1,r.implied_value_usd))).toFixed(1)}" r="3.2" fill="#b3261e" opacity="0.55"><title>${esc(r.name)} implied</title></circle>`).join('');
    $('#scatter').innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cap on TVL scatter"><rect x="0" y="0" width="${W}" height="${H}" fill="#fbfdff"/>${poly}<polyline points="${line.join(' ')}" fill="none" stroke="#173a5e" stroke-width="2"/>${dots}${boardDots}
      <text x="${pad}" y="20" font-size="12" fill="#5d6b82">log10 market cap / implied</text><text x="${W-90}" y="${H-10}" font-size="12" fill="#5d6b82">log10 TVL</text>
      <circle cx="${W-210}" cy="18" r="4" fill="#1b6b93"/><text x="${W-200}" y="22" font-size="11" fill="#5d6b82">dated comps</text>
      <circle cx="${W-120}" cy="18" r="4" fill="#b3261e"/><text x="${W-110}" y="22" font-size="11" fill="#5d6b82">top 40 implied</text></svg>`;
  }

  function renderHow() {
    $('#how-body').innerHTML = `
      <p>Implied value = value if launches × launch odds. The curve is OLS on log10(mcap) vs log10(TVL) over ${D.fit.datedComps} dated comparables, with shrunk/capped category offsets (k=${D.fit.k}, min n=${D.fit.minN}). Forward TVL applies the 7d change capped at ±20%. Launch odds come from a ridge-logistic model (intercept + category + age bucket, λ=${D.odds.lambda}) cross-fitted on all ${D.counts.total} protocols.</p>
      <p>Validation is nested: LOO x${D.validation.loo.nested.median.toFixed(2)} (flat x${D.validation.loo.flat.median.toFixed(2)}), walk-forward x${D.validation.walkForward.nested.pooled.median.toFixed(2)} (flat x${D.validation.walkForward.flat.median.toFixed(2)}), time-split x${D.validation.timeSplit.nested.median.toFixed(2)}, LOCO x${D.validation.loco.pooled.median.toFixed(2)}. Odds: Brier ${D.odds.calibration.brier.toFixed(4)}, log-loss ${D.odds.calibration.logloss.toFixed(4)}, AUC ${D.odds.calibration.auc.toFixed(3)}, ECE ${D.odds.calibration.ece.toFixed(4)}. Bands are empirical LOO quantiles: P50 ${pct(D.validation.bands.p50,0)}, P80 ${pct(D.validation.bands.p80,0)}.</p>
      <p>Farm net = expected drop (implied × drop share × capped pool slice) minus gas, T-bill opportunity cost, and sqrt exit slippage. FARM > $5, MARGINAL $0-$5, SKIP ≤ $0.</p>`;
    $('#lede').textContent = `${D.counts.ranked} ranked pre-token protocols from ${D.counts.total} snapshot protocols. ${D.counts.watchCovered}/${D.counts.watchlist} watchlist covered. LOO nested x${D.validation.loo.nested.median.toFixed(2)}, WF nested x${D.validation.walkForward.nested.pooled.median.toFixed(2)}, odds Brier ${D.odds.calibration.brier.toFixed(4)}.`;
  }

  function exportRows() {
    return filteredRows().map(r => {
      const e = econ(r);
      return { rank:r.rank, slug:r.slug, name:r.name, score:r._score, stage:stageLabel(r._stage), category:r.category, tvl_usd:r.tvl_usd, value_if_launches_usd:r.value_if_launches_usd, launch_odds:r.launch_odds, implied_value_usd:r.implied_value_usd, net_usd:e.net, per_hour:e.perHour, verdict:e.verdict, watchlist:r.watchlist };
    });
  }
  function download(name, content, type) {
    const blob = new Blob([content], {type});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  }

  function bindControls() {
    $('#q').addEventListener('input', e => { q = e.target.value; renderBoard(); });
    $('#sort').addEventListener('change', e => { sortKey = e.target.value; renderBoard(); });
    $('#verdict').addEventListener('change', e => { verdictFilter = e.target.value; renderBoard(); });
    $('#watch-only').addEventListener('change', e => { watchOnly = e.target.checked; renderBoard(); });
    $('#deposit').addEventListener('input', e => { deposit = deposits[+e.target.value]; $('#deposit-out').textContent = money(deposit); syncAll(); });
    $('#share').addEventListener('input', e => { share = shares[+e.target.value]; $('#share-out').textContent = pct(share,0); syncAll(); });
    $('#horizon').addEventListener('input', e => { horizonWeeks = +e.target.value; $('#horizon-out').textContent = `${horizonWeeks} weeks`; syncAll(); });
    $('#export-csv').addEventListener('click', () => {
      const rows = exportRows();
      const cols = Object.keys(rows[0] || {rank:1});
      const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => JSON.stringify(r[c] ?? '')).join(','))).join('\n');
      download('token-radar-v5.csv', csv, 'text/csv');
    });
    $('#export-json').addEventListener('click', () => download('token-radar-v5.json', JSON.stringify(exportRows(), null, 2), 'application/json'));
    $('#detail-close').addEventListener('click', () => { $('#detail').classList.add('hidden'); history.replaceState(null,'', location.pathname + location.search); });
    window.addEventListener('hashchange', applyHash);
  }

  function applyHash() {
    const h = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (!h) return;
    const params = new URLSearchParams(h.includes('=') ? h : h.replace(/;/g,'&'));
    if (h.startsWith('detail=') || params.get('detail')) {
      const slug = h.startsWith('detail=') ? h.slice('detail='.length).split('&')[0] : params.get('detail');
      const plan = params.get('plan') || (h.includes('plan=open') ? 'open' : null);
      if (plan === 'open') openPlans.add(slug);
      renderBoard();
      openDetail(slug);
    }
    if (h === 'evidence' || params.get('evidence')) {
      document.getElementById('evidence').scrollIntoView({behavior:'smooth'});
    }
  }

  function syncAll() { renderKpis(); renderTabs(); renderBoard(); renderSmartMoney(); renderMovers(); renderVerify();
    if (!$('#detail').classList.contains('hidden')) { const slug = $('#detail-sub').textContent.split(' · ')[0]; openDetail(slug); }
  }

  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function renderVerify() {
    const rows = D.rows;
    const ranksOk = rows.every((r, i) => r.rank === i + 1);
    const nonRising = rows.every((r, i) => i === 0 || r.implied_value_usd <= rows[i-1].implied_value_usd);
    const watchOk = D.counts.watchCovered === D.counts.watchlist;
    const ledgerOk = D.counts.total === (D.counts.ranked + D.counts.trading + D.counts.setAside);
    const recomputed = fnv1aHex(JSON.stringify(rows.map(r => [r.slug, r.rank, r.implied_value_usd])));
    const sumOk = recomputed === D.boardChecksum;
    // live odds recompute sample
    let oddsOk = 0;
    for (const r of rows) {
      const z = D.odds.intercept + r.cat_effect + r.age_effect;
      const o = Math.max(0.05, Math.min(0.9, 1/(1+Math.exp(-z))));
      if (Math.abs(o - r.launch_odds) < 1e-9) oddsOk++;
    }
    const checks = [
      ['Ranks 1-198 in order', ranksOk, `${rows.length} rows, rank1=${rows[0].rank}, rankN=${rows[rows.length-1].rank}`],
      ['Implied value never rises', nonRising, nonRising ? 'monotone non-rising by rank' : 'violation found'],
      ['Watchlist covered', watchOk, `${D.counts.watchCovered}/${D.counts.watchlist}`],
      ['Ledger totals', ledgerOk, `${D.counts.ranked}+${D.counts.trading}+${D.counts.setAside}=${D.counts.ranked+D.counts.trading+D.counts.setAside} / ${D.counts.total}`],
      ['Board checksum (FNV-1a)', sumOk, `data ${D.boardChecksum} / live ${recomputed}`],
      ['Odds recomputed from logit', oddsOk === rows.length, `${oddsOk}/${rows.length} exact`],
    ];
    $('#verify-body').innerHTML = checks.map(([label, ok, detail]) =>
      `<div class="check ${ok?'pass':'fail'}"><div class="s">${ok?'PASS':'FAIL'}: ${esc(label)}</div><div class="dim">${esc(detail)}</div></div>`
    ).join('');
  }

  function init() {
    renderHow();
    bindControls();
    renderKpis();
    renderTabs();
    renderBoard();
    renderSmartMoney();
    renderMovers();
    renderEvidence();
    renderVerify();
    applyHash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
