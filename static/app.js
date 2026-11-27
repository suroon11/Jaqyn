// Jaqyn — одно приложение: гость (/g/:код), хозяин (/host/:код), МЧС (/rescue), рейнджер (/ranger).
{
  const $ = s => document.querySelector(s);
  const view = $('#view');
  const ESC = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);
  const store = {
    get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del: k => { try { localStorage.removeItem(k); } catch (_) {} },
  };
  let CFG = {demo: true, alarm_grace: 60, band_price: 2000, telegram: false};
  // В Android-приложении страница открыта локально, а данные берутся с сервера по адресу BASE.
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  let BASE = String(store.get('jq_base') || window.JAQYN_DEFAULT_BASE || '').replace(/\/+$/, '');
  const U = p => BASE + p;
  // Android Chrome предлагает установить сайт как приложение — ловим событие заранее.
  let installEvt = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; });
  const timers = [];
  const clearTimers = () => { while (timers.length) clearInterval(timers.pop()); };
  let source = null;
  const closeStream = () => { if (source) { source.close(); source = null; } };

  async function api(path, {method = 'GET', body, pin} = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (pin) headers['X-Pin'] = pin;
    const r = await fetch(U(path), {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
    let data = null;
    try { data = await r.json(); } catch (_) {}
    if (!r.ok) {
      const d = data && data.detail;
      const msg = typeof d === 'string' ? d : Array.isArray(d) ? 'Проверьте поля формы' : 'Ошибка ' + r.status;
      const e = new Error(msg); e.status = r.status; throw e;
    }
    return data;
  }

  let toastT = null;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500);
  }
  function beep() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      [0, .25, .5].forEach(d => {
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
        g.gain.setValueAtTime(.18, ac.currentTime + d); g.gain.exponentialRampToValueAtTime(.001, ac.currentTime + d + .2);
        o.start(ac.currentTime + d); o.stop(ac.currentTime + d + .22);
      });
    } catch (_) {}
    if (navigator.vibrate) navigator.vibrate([300, 120, 300]);
  }
  const fmtTime = ts => ts ? new Date(ts * 1000).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'}) : '—';
  const fmtDate = ts => ts ? new Date(ts * 1000).toLocaleString('ru-RU', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'}) : '—';
  function fmtLeft(sec) {
    const neg = sec < 0; sec = Math.abs(Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return (neg ? '−' : '') + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }
  const setBar = (title, right = '') => { $('#barTitle').textContent = title; $('#barRight').innerHTML = right; };
  const liveHtml = on => `<span class="live ${on ? '' : 'off'}"><i></i>${on ? 'онлайн' : 'нет связи'}</span>`;
  const now = () => Math.floor(Date.now() / 1000);

  // ================================================================ переводы для гостя
  const L = {
    ru: {lang: 'Русский', choose: 'Выберите язык', welcome: 'Добро пожаловать', at: 'Гостевой дом',
      passport: 'Паспорт', name: 'Имя и фамилия латиницей', country: 'Страна', pno: 'Номер паспорта', birth: 'Дата рождения', sex: 'Пол',
      mrz: 'Две нижние строки паспорта (MRZ)', mrzHint: 'Вставьте строки с символами <<, поля заполнятся сами', photo: 'Сфотографировать паспорт (бета)',
      demo: 'Заполнить пример', next: 'Далее', back: 'Назад', why: 'Данные нужны по закону: хозяин обязан уведомить о вашем приезде через eQonaq.',
      route: 'Куда идёте?', hours: 'ч', risk: 'риск', group: 'Сколько человек', returnIn: 'Когда вернётесь', emergency: 'Экстренный контакт (телефон)',
      medical: 'Важно для спасателей (аллергии, болезни) — необязательно', band: 'Взять SOS-часы Jaqyn Band', bandHint: 'Работают без мобильной связи. Хозяин выдаст их перед выходом.',
      pay: 'Оплата', total: 'К оплате', parkFee: 'Сбор нацпарка', bandFee: 'Прокат часов', kaspi: 'Kaspi QR', alipay: 'Alipay+', card: 'Карта',
      payNote: 'Демо: настоящая оплата не проводится.', scanPay: 'Отсканируйте QR в приложении', paid: 'Я оплатил', sending: 'Отправляем…',
      done: 'Готово, хорошего пути!', eq: 'Вы зарегистрированы в eQonaq', mchs: 'Маршрут передан спасателям', paidOk: 'Оплачено',
      ticket: 'Билет в нацпарк', ticketHint: 'Работает без интернета. Покажите рейнджеру.', backBy: 'Вернитесь до', left: 'осталось',
      returned: 'Я вернулся', sos: 'SOS', hold: 'держите 3 с', sosSent: 'SOS отправлен. Хозяин и спасатели знают, где вы.',
      offline: 'Нет связи. Нажмите SOS на часах Jaqyn Band или звоните 112.', newTrip: 'Новая поездка', welcomeBack: 'С возвращением!',
      st: {active: 'в пути', late: 'опаздываете', alarm: 'тревога', sos: 'SOS', returned: 'вернулись'},
      riskL: {'низкий': 'низкий', 'средний': 'средний', 'высокий': 'высокий'}, sig: {ok: 'есть связь', drop: 'связь пропадает', none: 'связи нет'},
      demoTime: 'через 2 мин (демо)', h: 'ч'},
    en: {lang: 'English', choose: 'Choose language', welcome: 'Welcome', at: 'Guest house',
      passport: 'Passport', name: 'Full name (Latin letters)', country: 'Country', pno: 'Passport number', birth: 'Date of birth', sex: 'Sex',
      mrz: 'Two bottom lines of passport (MRZ)', mrzHint: 'Paste the lines with << and fields fill in automatically', photo: 'Take a photo of passport (beta)',
      demo: 'Fill example', next: 'Next', back: 'Back', why: 'Required by law: your host must notify authorities of your stay via eQonaq.',
      route: 'Where are you going?', hours: 'h', risk: 'risk', group: 'Group size', returnIn: 'Back in', emergency: 'Emergency contact (phone)',
      medical: 'For rescuers (allergies, conditions) — optional', band: 'Take a Jaqyn Band SOS watch', bandHint: 'Works without mobile signal. Your host hands it out before you leave.',
      pay: 'Payment', total: 'Total', parkFee: 'National park fee', bandFee: 'Watch rental', kaspi: 'Kaspi QR', alipay: 'Alipay+', card: 'Card',
      payNote: 'Demo: no real payment is made.', scanPay: 'Scan the QR in your app', paid: 'I have paid', sending: 'Sending…',
      done: 'All set, have a great hike!', eq: 'Registered in eQonaq', mchs: 'Route shared with rescuers', paidOk: 'Paid',
      ticket: 'National park ticket', ticketHint: 'Works offline. Show it to the ranger.', backBy: 'Be back by', left: 'left',
      returned: "I'm back", sos: 'SOS', hold: 'hold 3 s', sosSent: 'SOS sent. Your host and rescuers know where you are.',
      offline: 'No signal. Press SOS on your Jaqyn Band watch or call 112.', newTrip: 'New trip', welcomeBack: 'Welcome back!',
      st: {active: 'on the trail', late: 'overdue', alarm: 'alarm', sos: 'SOS', returned: 'back'},
      riskL: {'низкий': 'low', 'средний': 'medium', 'высокий': 'high'}, sig: {ok: 'signal', drop: 'patchy signal', none: 'no signal'},
      demoTime: 'in 2 min (demo)', h: 'h'},
    zh: {lang: '中文', choose: '选择语言', welcome: '欢迎', at: '民宿',
      passport: '护照', name: '姓名（拼音）', country: '国家', pno: '护照号码', birth: '出生日期', sex: '性别',
      mrz: '护照底部两行（MRZ）', mrzHint: '粘贴带 << 的两行，自动填写', photo: '拍摄护照（测试版）',
      demo: '填写示例', next: '下一步', back: '返回', why: '依法要求：民宿须通过 eQonaq 登记您的入住。',
      route: '您要去哪里？', hours: '小时', risk: '风险', group: '人数', returnIn: '返回时间', emergency: '紧急联系人（电话）',
      medical: '给救援人员（过敏、疾病）— 可选', band: '租用 Jaqyn Band 求救手表', bandHint: '无手机信号也能用。出发前由民宿发放。',
      pay: '付款', total: '合计', parkFee: '国家公园门票', bandFee: '手表租金', kaspi: 'Kaspi QR', alipay: '支付宝', card: '银行卡',
      payNote: '演示：不会真实扣款。', scanPay: '用应用扫描二维码', paid: '我已付款', sending: '发送中…',
      done: '完成，祝您旅途愉快！', eq: '已在 eQonaq 登记', mchs: '路线已发送给救援人员', paidOk: '已付款',
      ticket: '国家公园门票', ticketHint: '无网络也可用。请出示给护林员。', backBy: '请在此前返回', left: '剩余',
      returned: '我已返回', sos: 'SOS', hold: '按住 3 秒', sosSent: '求救已发送。民宿和救援人员知道您的位置。',
      offline: '没有信号。请按 Jaqyn Band 手表上的 SOS 或拨打 112。', newTrip: '新行程', welcomeBack: '欢迎回来！',
      st: {active: '途中', late: '已超时', alarm: '警报', sos: 'SOS', returned: '已返回'},
      riskL: {'низкий': '低', 'средний': '中', 'высокий': '高'}, sig: {ok: '有信号', drop: '信号不稳', none: '无信号'},
      demoTime: '2 分钟后（演示）', h: '小时'},
    hi: {lang: 'हिन्दी', choose: 'भाषा चुनें', welcome: 'स्वागत है', at: 'गेस्ट हाउस',
      passport: 'पासपोर्ट', name: 'पूरा नाम (लैटिन अक्षर)', country: 'देश', pno: 'पासपोर्ट नंबर', birth: 'जन्म तिथि', sex: 'लिंग',
      mrz: 'पासपोर्ट की नीचे की दो पंक्तियाँ (MRZ)', mrzHint: '<< वाली पंक्तियाँ चिपकाएँ, फ़ील्ड अपने आप भरेंगे', photo: 'पासपोर्ट की फ़ोटो लें (बीटा)',
      demo: 'उदाहरण भरें', next: 'आगे', back: 'पीछे', why: 'कानूनन ज़रूरी: मेज़बान को eQonaq में आपकी जानकारी देनी होती है।',
      route: 'आप कहाँ जा रहे हैं?', hours: 'घं', risk: 'जोखिम', group: 'कितने लोग', returnIn: 'कब लौटेंगे', emergency: 'आपातकालीन संपर्क (फ़ोन)',
      medical: 'बचावकर्मियों के लिए (एलर्जी, बीमारी) — वैकल्पिक', band: 'Jaqyn Band SOS घड़ी लें', bandHint: 'मोबाइल नेटवर्क के बिना काम करती है। मेज़बान निकलने से पहले देगा।',
      pay: 'भुगतान', total: 'कुल', parkFee: 'राष्ट्रीय उद्यान शुल्क', bandFee: 'घड़ी किराया', kaspi: 'Kaspi QR', alipay: 'Alipay+', card: 'कार्ड',
      payNote: 'डेमो: असली भुगतान नहीं होता।', scanPay: 'ऐप में QR स्कैन करें', paid: 'मैंने भुगतान कर दिया', sending: 'भेज रहे हैं…',
      done: 'हो गया, यात्रा शुभ हो!', eq: 'eQonaq में पंजीकृत', mchs: 'मार्ग बचाव दल को भेजा गया', paidOk: 'भुगतान हुआ',
      ticket: 'राष्ट्रीय उद्यान टिकट', ticketHint: 'बिना इंटरनेट के काम करता है। रेंजर को दिखाएँ।', backBy: 'इससे पहले लौटें', left: 'बाकी',
      returned: 'मैं लौट आया', sos: 'SOS', hold: '3 सेकंड दबाएँ', sosSent: 'SOS भेजा गया। मेज़बान और बचाव दल जानते हैं आप कहाँ हैं।',
      offline: 'नेटवर्क नहीं। Jaqyn Band घड़ी पर SOS दबाएँ या 112 पर कॉल करें।', newTrip: 'नई यात्रा', welcomeBack: 'वापसी पर स्वागत!',
      st: {active: 'रास्ते में', late: 'देर हो गई', alarm: 'अलार्म', sos: 'SOS', returned: 'लौट आए'},
      riskL: {'низкий': 'कम', 'средний': 'मध्यम', 'высокий': 'ऊँचा'}, sig: {ok: 'नेटवर्क है', drop: 'नेटवर्क कमज़ोर', none: 'नेटवर्क नहीं'},
      demoTime: '2 मिनट में (डेमो)', h: 'घं'},
  };
  const COUNTRIES = [
    ['Китай', 'China', '中国', 'चीन', 'CHN'], ['Индия', 'India', '印度', 'भारत', 'IND'], ['Германия', 'Germany', '德国', 'जर्मनी', 'DEU'],
    ['Россия', 'Russia', '俄罗斯', 'रूस', 'RUS'], ['Корея', 'Korea', '韩国', 'कोरिया', 'KOR'], ['Турция', 'Türkiye', '土耳其', 'तुर्की', 'TUR'],
    ['США', 'USA', '美国', 'अमेरिका', 'USA'], ['Казахстан', 'Kazakhstan', '哈萨克斯坦', 'कज़ाख़स्तान', 'KAZ'], ['Другая', 'Other', '其他', 'अन्य', ''],
  ];
  const LANG_IDX = {ru: 0, en: 1, zh: 2, hi: 3};
  const SIG = {kolsai1: 'ok', kolsai2: 'drop', kolsai3: 'none', kaindy: 'none'};
  const routeName = (r, lang) => r['name_' + lang] || r.name;

  // ================================================================ MRZ паспорта (ICAO 9303, TD3)
  const mrzVal = c => c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55;
  const mrzCheck = s => String([...s].reduce((a, c, i) => a + mrzVal(c) * [7, 3, 1][i % 3], 0) % 10);
  function parseMRZ(text) {
    const lines = text.toUpperCase().replace(/[ \t]/g, '').replace(/«/g, '<<').split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 40 && l.includes('<'));
    const i = lines.findIndex(l => l[0] === 'P');
    if (i < 0 || !lines[i + 1]) return null;
    const l1 = lines[i].padEnd(44, '<'), l2 = lines[i + 1].padEnd(44, '<');
    const [sur, given = ''] = l1.slice(5).split('<<');
    const title = s => s.replace(/<+/g, ' ').trim().toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
    const no = l2.slice(0, 9), b = l2.slice(13, 19), nat = l2.slice(10, 13).replace(/</g, '');
    const yy = +b.slice(0, 2), year = (yy > new Date().getFullYear() % 100 ? 1900 : 2000) + yy;
    const c = COUNTRIES.find(x => x[4] && x[4] === nat);
    return {
      full_name: (title(given) + ' ' + title(sur)).trim(), passport_no: no.replace(/</g, ''),
      birth_date: `${year}-${b.slice(2, 4)}-${b.slice(4, 6)}`, sex: l2[20] === '<' ? '' : l2[20],
      country: c ? c[0] : 'Другая', ok: mrzCheck(no) === l2[9] && mrzCheck(b) === l2[19],
    };
  }
  function demoMRZ() {
    const no = 'E12345678', b = '900314', exp = '330101';
    const l2 = no + mrzCheck(no) + 'CHN' + b + mrzCheck(b) + 'M' + exp + mrzCheck(exp);
    return 'P<CHNLI<<WEI'.padEnd(44, '<') + '\n' + l2.padEnd(42, '<') + '<0';
  }

  // ================================================================ гость
  async function guest(code) {
    setBar('', '');
    let host;
    try { host = await api('/api/hosts/' + encodeURIComponent(code)); } catch (e) { host = store.get('jq_host_' + code); }
    if (!host) { view.innerHTML = `<main class="narrow"><div class="sheet"><h1 class="title">Гостевой дом не найден</h1><p class="sub">Проверьте QR-код.</p></div></main>`; return; }
    store.set('jq_host_' + code, host);
    const key = 'jq_trip_' + code;
    let routes = store.get('jq_routes') || [];
    try { routes = await api('/api/routes'); store.set('jq_routes', routes); } catch (_) {}
    const S = {step: 'lang', lang: (store.get(key) || {}).lang || 'ru', g: {}, route: null, group: 1, ret: null, band: false, pay: 'kaspi'};
    if (store.get(key)) S.step = 'done';
    const t = () => L[S.lang];
    const stepIdx = {lang: 0, passport: 1, route: 2, pay: 3, done: 4};
    const shell = inner => `<main class="narrow stack fade-in">
      <div class="guest-top"><div><div class="k">${esc(t().at)}</div><b>${esc(host.name)}</b></div>
      ${S.step !== 'lang' && S.step !== 'done' ? `<button class="btn ghost sm" data-act="lang" aria-label="${esc(t().choose)}">🌐 ${esc(t().lang)}</button>` : ''}</div>
      ${S.step !== 'done' ? `<div class="steps" aria-hidden="true">${[1, 2, 3, 4].map(i => `<i class="${stepIdx[S.step] >= i - 1 ? 'on' : ''}"></i>`).join('')}</div>` : ''}
      ${inner}</main>`;

    function render() {
      clearTimers();
      document.documentElement.lang = S.lang === 'zh' ? 'zh-CN' : S.lang;
      if (S.step === 'lang') {
        view.innerHTML = shell(`<div class="sheet stack"><h1 class="title">${esc(t().welcome)}</h1><p class="sub">${esc(t().choose)}</p>
          <div class="langs">${Object.entries(L).map(([k, v]) => `<button class="lang" data-lang="${k}">${esc(v.lang)}<small>${esc(v.welcome)}</small></button>`).join('')}</div></div>`);
      } else if (S.step === 'passport') {
        const g = S.g, li = LANG_IDX[S.lang];
        view.innerHTML = shell(`<form class="sheet stack" id="f">
          <h1 class="title">${esc(t().passport)}</h1><p class="hint">${esc(t().why)}</p>
          <label>${esc(t().mrz)}<textarea id="mrz" class="mono" spellcheck="false" placeholder="P&lt;CHNLI&lt;&lt;WEI&lt;&lt;&lt;…"></textarea><span class="hint">${esc(t().mrzHint)}</span></label>
          <div class="row"><label class="btn ghost sm" style="flex-direction:row">📷 ${esc(t().photo)}<input type="file" accept="image/*" capture="environment" id="photo" class="hide"></label>
          <button type="button" class="btn ghost sm" data-act="demo">${esc(t().demo)}</button></div>
          <p class="hint" id="ocr"></p>
          <label>${esc(t().name)}<input name="full_name" required minlength="2" autocomplete="name" value="${esc(g.full_name)}"></label>
          <label>${esc(t().country)}<select name="country">${COUNTRIES.map(c => `<option value="${esc(c[0])}" ${g.country === c[0] ? 'selected' : ''}>${esc(c[li])}</option>`).join('')}</select></label>
          <div class="grid2"><label>${esc(t().pno)}<input name="passport_no" required minlength="3" value="${esc(g.passport_no)}" autocapitalize="characters"></label>
          <label>${esc(t().birth)}<input name="birth_date" type="date" value="${esc(g.birth_date)}"></label></div>
          <div class="row"><button type="button" class="btn ghost" data-act="back">${esc(t().back)}</button><button class="btn" style="flex:1">${esc(t().next)}</button></div>
        </form>`);
        const fill = d => { if (!d) return false; Object.assign(S.g, d); for (const k of ['full_name', 'passport_no', 'birth_date', 'country']) { const el = $('#f [name=' + k + ']'); if (el && d[k]) el.value = d[k]; } return true; };
        $('#mrz').addEventListener('input', e => { const d = parseMRZ(e.target.value); if (fill(d)) $('#ocr').textContent = d.ok ? '✓ MRZ' : '⚠ MRZ: проверьте номер и дату'; });
        $('#photo').addEventListener('change', e => ocrPassport(e.target.files[0], fill));
        $('#f').addEventListener('submit', e => { e.preventDefault(); const fd = new FormData(e.target); Object.assign(S.g, Object.fromEntries(fd)); S.step = 'route'; render(); });
      } else if (S.step === 'route') {
        const r = S.route && routes.find(x => x.id === S.route);
        const opts = [2, 3, 4, 6, 8, 10, 12].map(h => [h * 60, h + ' ' + t().h]);
        if (CFG.demo) opts.unshift([2, t().demoTime]);
        if (r && S.ret === null) S.ret = r.hours * 60;
        view.innerHTML = shell(`<form class="sheet stack" id="f"><h1 class="title">${esc(t().route)}</h1>
          <div class="stack">${routes.map(x => `<button type="button" class="route ${S.route === x.id ? 'on' : ''}" data-route="${esc(x.id)}">
            <b>${esc(routeName(x, S.lang))}</b><span class="row"><span class="chip">${x.hours} ${esc(t().hours)}</span>
            <span class="chip">${esc(t().risk)}: ${esc(t().riskL[x.risk] || x.risk)}</span><span class="chip ${SIG[x.id] === 'none' ? 'bad' : ''}">${esc(t().sig[SIG[x.id]] || '')}</span></span></button>`).join('')}</div>
          <div class="grid2"><label>${esc(t().group)}<span class="stepper"><button type="button" data-act="minus" aria-label="−">−</button><b>${S.group}</b><button type="button" data-act="plus" aria-label="+">+</button></span></label>
          <label>${esc(t().returnIn)}<select id="ret">${opts.map(([v, l]) => `<option value="${v}" ${S.ret === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
          <label>${esc(t().emergency)}<input name="emergency_contact" type="tel" value="${esc(S.g.emergency_contact)}" placeholder="+86 …"></label>
          <label>${esc(t().medical)}<input name="medical" value="${esc(S.g.medical)}"></label>
          <label class="check"><input type="checkbox" id="band" ${S.band ? 'checked' : ''}><span><b>${esc(t().band)}</b> · ${CFG.band_price} ₸<br><span class="hint">${esc(t().bandHint)}</span></span></label>
          <div class="row"><button type="button" class="btn ghost" data-act="back">${esc(t().back)}</button><button class="btn" style="flex:1" ${S.route ? '' : 'disabled'}>${esc(t().next)}</button></div></form>`);
        const keep = () => { S.g.emergency_contact = $('#f [name=emergency_contact]').value; S.g.medical = $('#f [name=medical]').value; S.ret = +$('#ret').value; S.band = $('#band').checked; };
        view.querySelectorAll('[data-route]').forEach(b => b.addEventListener('click', () => {
          keep(); S.route = b.dataset.route; const rr = routes.find(x => x.id === S.route); S.ret = rr.hours * 60; S.band = S.band || SIG[S.route] === 'none'; render();
        }));
        $('[data-act=minus]').addEventListener('click', () => { keep(); S.group = Math.max(1, S.group - 1); render(); });
        $('[data-act=plus]').addEventListener('click', () => { keep(); S.group = Math.min(20, S.group + 1); render(); });
        $('#f').addEventListener('submit', e => { e.preventDefault(); keep(); S.step = 'pay'; render(); });
      } else if (S.step === 'pay') {
        const r = routes.find(x => x.id === S.route);
        const fee = r.fee * S.group, total = fee + (S.band ? CFG.band_price : 0);
        view.innerHTML = shell(`<div class="sheet stack"><h1 class="title">${esc(t().pay)}</h1>
          <div class="lines"><div><span>${esc(t().parkFee)} × ${S.group}</span><b>${fee.toLocaleString('ru-RU')} ₸</b></div>
          ${S.band ? `<div><span>${esc(t().bandFee)}</span><b>${CFG.band_price.toLocaleString('ru-RU')} ₸</b></div>` : ''}
          <div><span>${esc(t().total)}</span><b class="big num">${total.toLocaleString('ru-RU')} ₸</b></div></div>
          <div class="pay-tabs">${['kaspi', 'alipay', 'card'].map(m => `<button data-pay="${m}" class="${S.pay === m ? 'on' : ''}">${esc(t()[m])}</button>`).join('')}</div>
          <div class="payqr"><div class="box" aria-hidden="true"></div><b>${esc(S.pay === 'card' ? t().card : t().scanPay)}</b><span class="hint">${esc(t().payNote)}</span></div>
          <p class="err" id="err" role="alert"></p>
          <div class="row"><button class="btn ghost" data-act="back">${esc(t().back)}</button><button class="btn" style="flex:1" id="paid">${esc(t().paid)}</button></div></div>`);
        view.querySelectorAll('[data-pay]').forEach(b => b.addEventListener('click', () => { S.pay = b.dataset.pay; render(); }));
        $('#paid').addEventListener('click', async e => {
          e.target.disabled = true; e.target.textContent = t().sending;
          try {
            const d = await api(`/api/hosts/${encodeURIComponent(code)}/checkin`, {method: 'POST', body: {
              guest: {...S.g, lang: S.lang}, route_id: S.route, group_size: S.group, return_in_minutes: S.ret, pay_method: S.pay, want_band: S.band}});
            store.set(key, {id: d.trip.id, token: d.token, ticket: d.ticket, ticket_svg: d.ticket_svg, trip: d.trip, lang: S.lang});
            S.step = 'done'; render();
          } catch (err) { $('#err').textContent = err.message; e.target.disabled = false; e.target.textContent = t().paid; }
        });
      } else if (S.step === 'done') {
        renderDone();
      }
      view.querySelectorAll('[data-lang]').forEach(b => b.addEventListener('click', () => { S.lang = b.dataset.lang; S.step = 'passport'; render(); }));
      view.querySelectorAll('[data-act=lang]').forEach(b => b.addEventListener('click', () => { S.step = 'lang'; render(); }));
      view.querySelectorAll('[data-act=back]').forEach(b => b.addEventListener('click', () => { S.step = {passport: 'lang', route: 'passport', pay: 'route'}[S.step]; render(); }));
      const demo = view.querySelector('[data-act=demo]');
      if (demo) demo.addEventListener('click', () => { $('#mrz').value = demoMRZ(); $('#mrz').dispatchEvent(new Event('input')); });
    }

    function renderDone() {
      const saved = store.get(key);
      S.lang = saved.lang || S.lang;
      const tr = saved.trip;
      const isBack = tr.status === 'returned';
      const total = Math.max(1, tr.expected_return - tr.start_at);
      view.innerHTML = shell(`<section class="sheet timer-card">
          <div class="row between"><span class="k">${esc(isBack ? t().welcomeBack : t().done)}</span><span class="chip st-${esc(tr.status)}" id="st">${esc(t().st[tr.status] || tr.status)}</span></div>
          ${isBack ? `<div class="num" style="font-size:56px">✓</div><div class="k">${esc(routeName(tr.route, S.lang))}</div>` : `
          <div class="num" id="cd">—</div>
          <div class="row between"><span class="k">${esc(t().backBy)} <b style="color:var(--ink)">${fmtTime(tr.expected_return)}</b></span><span class="k">${esc(routeName(tr.route, S.lang))}</span></div>
          <div class="prog" aria-hidden="true"><i id="pg" style="width:0"></i></div>`}
        </section>
        <div class="hscroll" role="list">
          <div class="glow" role="listitem"><span class="ok">✓</span><span><b>${esc(t().eq)}</b><br><span class="mono" style="opacity:.75">${esc(tr.eqonaq_ref)}</span></span></div>
          <div class="glow blue" role="listitem"><span class="ok">✓</span><span><b>${esc(t().mchs)}</b><br><span class="mono" style="opacity:.75">${esc(tr.mchs_ref)}</span></span></div>
          <div class="glow" role="listitem"><span class="ok">₸</span><span><b>${esc(t().paidOk)}</b><br><span class="num" style="font-size:30px">${Number(tr.amount).toLocaleString('ru-RU')} ₸</span></span></div>
        </div>
        <section class="sheet ticket"><b>${esc(t().ticket)}</b>${saved.ticket_svg || ''}<span class="hint">${esc(t().ticketHint)}</span></section>
        ${isBack ? `<button class="btn lime wide" data-act="new">${esc(t().newTrip)}</button>` : `
        <p class="sos-msg hint" id="sosMsg" role="status"></p>
        <div class="actbar"><button class="sosbig" id="sos" aria-label="SOS — ${esc(t().hold)}"><span>${esc(t().sos)}<small>${esc(t().hold)}</small></span></button>
          <button class="btn lime" data-act="returned">${esc(t().returned)}</button></div>`}`);
      const cd = $('#cd');
      if (cd) {
        const pg = $('#pg');
        const tick = () => { const left = tr.expected_return - now(); cd.textContent = fmtLeft(left); cd.classList.toggle('neg', left < 0);
          pg.style.width = Math.min(100, Math.max(0, (now() - tr.start_at) / total * 100)) + '%'; };
        tick(); timers.push(setInterval(tick, 1000));
      }
      const refresh = async () => {
        try {
          const fresh = await api(`/api/trips/${saved.id}?token=${encodeURIComponent(saved.token)}`);
          const changed = fresh.status !== saved.trip.status;
          saved.trip = fresh; store.set(key, saved);
          if (changed) renderDone();
        } catch (_) {}
      };
      timers.push(setInterval(refresh, 10000)); refresh();
      const nb = view.querySelector('[data-act=new]');
      if (nb) nb.addEventListener('click', () => { store.del(key); S.step = 'lang'; S.g = {}; S.route = null; render(); });
      const rb = view.querySelector('[data-act=returned]');
      if (rb) rb.addEventListener('click', async () => {
        try { saved.trip = await api(`/api/trips/${saved.id}/return`, {method: 'POST', body: {token: saved.token}}); store.set(key, saved); renderDone(); }
        catch (e) { toast(e.status ? e.message : t().offline); }
      });
      const sb = $('#sos');
      if (sb) holdButton(sb, 3000, async () => {
        const msg = $('#sosMsg');
        const pos = await new Promise(res => {
          if (!navigator.geolocation) return res(null);
          navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), {timeout: 4000, maximumAge: 60000});
        });
        try {
          saved.trip = await api(`/api/trips/${saved.id}/sos`, {method: 'POST', body: {token: saved.token, lat: pos ? pos.latitude : null, lon: pos ? pos.longitude : null}});
          store.set(key, saved); msg.textContent = t().sosSent; msg.style.color = 'var(--lime)'; beep();
          $('#st').className = 'chip st-sos'; $('#st').textContent = t().st.sos;
        } catch (e) { msg.textContent = t().offline; msg.style.color = '#FFB4A3'; }
      });
    }
    render();
  }

  async function ocrPassport(file, fill) {
    const out = $('#ocr');
    if (!file) return;
    out.textContent = 'Распознаём MRZ…';
    try {
      if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
      const res = await window.Tesseract.recognize(file, 'eng', {tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'});
      const d = parseMRZ(res.data.text.replace(/ /g, ''));
      if (fill(d)) { $('#mrz').value = res.data.text.trim(); out.textContent = d.ok ? '✓ MRZ распознан' : '⚠ Распознано с ошибками, проверьте поля'; }
      else out.textContent = 'Не нашли MRZ на фото. Введите данные вручную.';
    } catch (_) { out.textContent = 'Распознавание недоступно. Введите данные вручную.'; }
  }

  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function loadCss(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  }

  function holdButton(btn, ms, onDone) {
    let raf = null, t0 = 0, busy = false;
    const set = p => btn.style.setProperty('--p', p);
    const frame = t => {
      const p = Math.min(100, (t - t0) / ms * 100); set(p);
      if (p < 100) { raf = requestAnimationFrame(frame); return; }
      raf = null; busy = true; if (navigator.vibrate) navigator.vibrate(200);
      Promise.resolve(onDone()).finally(() => { busy = false; setTimeout(() => set(0), 1500); });
    };
    const start = e => { e.preventDefault(); if (raf || busy) return; try { btn.setPointerCapture(e.pointerId); } catch (_) {} t0 = performance.now(); raf = requestAnimationFrame(frame); };
    const stop = () => { if (!raf) return; cancelAnimationFrame(raf); raf = null; set(0); };
    btn.addEventListener('pointerdown', start);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => btn.addEventListener(ev, stop));
    btn.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); t0 = performance.now(); if (!raf && !busy) raf = requestAnimationFrame(frame); } });
    btn.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') stop(); });
    btn.addEventListener('contextmenu', e => e.preventDefault());
  }

  // ================================================================ вход по PIN
  function pinForm(title, hint, onPin, err = '') {
    view.innerHTML = `<main><form class="card stack pin fade-in" id="pf"><h1 class="title">${esc(title)}</h1><p class="sub">${esc(hint)}</p>
      <label>PIN<input id="pin" inputmode="numeric" autocomplete="one-time-code" required autofocus></label><p class="err" role="alert">${esc(err)}</p>
      <button class="btn">Войти</button></form></main>`;
    $('#pf').addEventListener('submit', e => { e.preventDefault(); onPin($('#pin').value.trim()); });
  }

  function openStream(scope, pin, onMsg, setLive) {
    closeStream();
    source = new EventSource(U(`/api/stream?scope=${encodeURIComponent(scope)}&pin=${encodeURIComponent(pin)}`));
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);
    source.onmessage = e => { try { onMsg(JSON.parse(e.data)); } catch (_) {} };
  }

  // ================================================================ хозяин
  async function host(code) {
    const pinKey = 'jq_pin_host_' + code;
    let pin = store.get(pinKey);
    let data = null, live = false, reloadT = null;
    const setLive = on => { live = on; setBar(data ? data.host.name : 'Хозяин', liveHtml(on)); };

    async function load() {
      try { data = await api(`/api/host/${encodeURIComponent(code)}/board`, {pin}); render(); }
      catch (e) {
        if (e.status === 401) { store.del(pinKey); closeStream(); return pinForm('Табло хозяина', 'Демо-PIN: 1234', p => { pin = p; store.set(pinKey, p); start(); }, pin ? 'Неверный PIN' : ''); }
        toast(e.message);
      }
    }
    const busyUI = () => document.activeElement && document.activeElement.tagName === 'SELECT' && view.contains(document.activeElement);
    const reload = () => { clearTimeout(reloadT); reloadT = setTimeout(() => busyUI() ? reload() : load(), 300); };

    function render() {
      clearTimers();
      const picked = {};
      view.querySelectorAll('select[id^=band-]').forEach(el => { picked[el.id] = el.value; });
      setBar(data.host.name, liveHtml(live));
      const tr = data.trips, on = tr.filter(x => x.status !== 'returned');
      const cnt = s => tr.filter(x => s.includes(x.status)).length;
      const free = data.bands.filter(b => !b.trip_id);
      const guestUrl = (BASE || location.origin) + '/g/' + data.host.code;
      view.innerHTML = `<main class="stack fade-in">
        <div class="kpis">
          <div class="kpi good"><span class="k">В горах</span><b>${on.length}</b></div>
          <div class="kpi ${cnt(['late']) ? 'alert' : ''}"><span class="k">Опаздывают</span><b>${cnt(['late'])}</b></div>
          <div class="kpi ${cnt(['alarm', 'sos']) ? 'alert' : ''}"><span class="k">Тревога / SOS</span><b>${cnt(['alarm', 'sos'])}</b></div>
          <div class="kpi"><span class="k">Часы свободны</span><b>${free.length} / ${data.bands.length}</b></div>
        </div>
        <div class="board">
          <section class="stack" aria-label="Гости">
            ${tr.length ? tr.map(x => tripCard(x, free)).join('') : '<div class="card empty">Пока нет гостей. Повесьте QR на ресепшн.</div>'}
          </section>
          <aside class="stack">
            <div class="card qrbox"><b>QR для гостей</b><img src="${esc(U('/api/hosts/' + encodeURIComponent(data.host.code) + '/qr.svg'))}" alt="QR-код регистрации гостей">
              <a class="mono" href="${esc(guestUrl)}" target="_blank" rel="noopener">${esc(guestUrl.replace(/^https?:\/\//, ''))}</a>
              <span class="hint">Распечатайте и повесьте на ресепшн.</span></div>
            <div class="card stack"><b>Часы Jaqyn Band</b>${data.bands.map(b => `<div class="row between"><span class="mono">№ ${esc(b.id)}</span>
              <span class="hint">🔋 ${b.battery ?? '—'}% · ${b.trip_id ? 'выданы' : 'свободны'}</span></div>`).join('')}</div>
            <div class="card stack"><b>Telegram</b><span class="hint">${data.telegram_linked ? '✓ Уведомления приходят в Telegram.' : CFG.telegram ? 'Откройте бота с параметром start=' + esc(data.host.code) + '-PIN, чтобы получать тревоги.' : 'Бот не настроен на сервере (TELEGRAM_BOT_TOKEN).'}</span></div>
            <div class="card stack"><b>Лента</b><div class="feed">${data.events.map(ev => `<div><time>${fmtDate(ev.created_at)}</time>${esc(ev.message)}</div>`).join('') || '<span class="hint">Пусто</span>'}</div></div>
          </aside>
        </div></main>`;
      const tick = () => view.querySelectorAll('[data-ret]').forEach(el => {
        const left = +el.dataset.ret - now(); el.textContent = fmtLeft(left); el.classList.toggle('neg', left < 0);
      });
      tick(); timers.push(setInterval(tick, 1000));
      Object.entries(picked).forEach(([id, v]) => { const el = document.getElementById(id); if (el && [...el.options].some(o => o.value === v)) el.value = v; });
      view.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => act(b.dataset.act, +b.dataset.id, b)));
    }

    function tripCard(x, free) {
      const g = x.guest, done = x.status === 'returned';
      return `<article class="trip ${esc(x.status)}">
        <div><h3>${esc(g.full_name)} <span class="hint">· ${esc(g.country || '—')}</span></h3>
          <div class="meta">${esc(x.route.name)} · ${x.group_size} чел. · вышел ${fmtTime(x.start_at)} · вернуться до ${fmtTime(x.expected_return)}</div>
          <div class="row" style="margin-top:6px"><span class="chip st-${esc(x.status)}">${esc(x.status_ru)}</span>
          ${x.band ? `<span class="chip">⌚ ${esc(x.band.id)} · ${x.band.battery ?? '—'}%</span>` : ''}
          ${x.rescue_ack ? '<span class="chip bad">🚑 спасатели выехали</span>' : ''}
          ${g.phone ? `<span class="chip">☎ ${esc(g.phone)}</span>` : ''}</div></div>
        <div>${done ? `<span class="hint">вернулся ${fmtTime(x.returned_at)}</span>` : `<div class="k" style="text-align:right;margin-bottom:6px">до возврата</div><div class="timer" data-ret="${x.expected_return}"></div>`}</div>
        ${done ? '' : `<div class="acts">
          <button class="btn lime sm" data-act="return" data-id="${x.id}">✓ Вернулся</button>
          ${x.band ? `<button class="btn ghost sm" data-act="unband" data-id="${x.id}">Сдать часы ${esc(x.band.id)}</button>`
            : free.length ? `<select id="band-${x.id}" aria-label="Часы для ${esc(g.full_name)}">${free.map(b => `<option>${esc(b.id)}</option>`).join('')}</select><button class="btn ghost sm" data-act="band" data-id="${x.id}">⌚ Выдать часы</button>` : ''}
          ${CFG.demo && x.status === 'active' ? `<button class="btn ghost sm" data-act="late" data-id="${x.id}">⏩ Демо: опоздание</button>` : ''}
        </div>`}
      </article>`;
    }

    async function act(a, id, btn) {
      btn.disabled = true;
      try {
        if (a === 'return') await api(`/api/trips/${id}/return`, {method: 'POST', pin, body: {token: ''}});
        if (a === 'band') await api(`/api/host/${code}/trips/${id}/band`, {method: 'POST', pin, body: {band_id: $('#band-' + id).value}});
        if (a === 'unband') await api(`/api/host/${code}/trips/${id}/band`, {method: 'POST', pin, body: {band_id: null}});
        if (a === 'late') { await api(`/api/host/${code}/trips/${id}/demo-late`, {method: 'POST', pin}); toast(`Срок прошёл. Через ${CFG.alarm_grace} с без ответа поднимется тревога.`); }
        await load();
      } catch (e) { toast(e.message); btn.disabled = false; }
    }

    function start() {
      openStream('host:' + code, pin, m => {
        if (m.kind === 'event' && ['sos', 'alarm', 'late'].includes(m.event)) { beep(); toast(m.message); }
        reload();
      }, setLive);
      load();
      timers.push(setInterval(() => busyUI() || load(), 30000));
    }
    if (!pin) return pinForm('Табло хозяина', 'Демо-PIN: 1234', p => { pin = p; store.set(pinKey, p); start(); });
    start();
  }

  // ================================================================ МЧС
  async function rescue() {
    const pinKey = 'jq_pin_rescue';
    let pin = store.get(pinKey);
    let data = null, sel = null, map = null, layer = null, live = false, reloadT = null, mapReady = false, flown = '';
    const setLive = on => { live = on; setBar('Спасатели', liveHtml(on)); };
    const COLORS = {active: '#C8F25C', late: '#FBBF24', alarm: '#FF5A3C', sos: '#FF5A3C'};

    async function load() {
      try { data = await api('/api/rescue/overview', {pin}); render(); }
      catch (e) {
        if (e.status === 401) { store.del(pinKey); closeStream(); return pinForm('Панель спасателей', 'Демо-PIN: 112', p => { pin = p; store.set(pinKey, p); start(); }, pin ? 'Неверный PIN' : ''); }
        toast(e.message);
      }
    }
    const reload = () => { clearTimeout(reloadT); reloadT = setTimeout(load, 250); };
    const pos = x => x.last_lat != null ? [x.last_lat, x.last_lon] : x.route.path[x.route.path.length - 1];

    function render() {
      clearTimers();
      document.body.classList.add('night');
      setBar('Спасатели', liveHtml(live));
      const c = data.counts;
      if (!sel || !data.trips.some(t => t.id === sel)) sel = (data.trips[0] || {}).id || null;
      const cur = data.trips.find(t => t.id === sel);
      if (!view.querySelector('.rescue')) {
        view.innerHTML = `<div class="rescue"><div class="side" id="side"></div><div id="map" role="region" aria-label="Карта туристов"></div></div>`;
        initMap();
      }
      $('#side').innerHTML = `
        <div class="kpis">
          <div class="kpi ${c.sos ? 'alert' : ''}"><span class="k">SOS</span><b>${c.sos}</b></div>
          <div class="kpi ${c.alarm ? 'alert' : ''}"><span class="k">Тревога</span><b>${c.alarm}</b></div>
          <div class="kpi"><span class="k">Опаздывают</span><b>${c.late}</b></div>
          <div class="kpi"><span class="k">В пути</span><b>${c.active}</b></div>
        </div>
        ${cur ? detail(cur) : '<div class="card empty">Активных туристов нет.</div>'}
        ${data.trips.map(x => `<button class="inc ${x.id === sel ? 'sel' : ''} ${esc(x.status)}" data-sel="${x.id}">
          <span class="row between"><b>${esc(x.guest.full_name)}</b><span class="chip st-${esc(x.status)}">${esc(x.status_ru)}</span></span>
          <span class="k">${esc(x.route.name)} · ${esc(x.host.name)} · до ${fmtTime(x.expected_return)}</span></button>`).join('')}
        <div class="card stack"><b>Лента</b><div class="feed">${data.events.map(ev => `<div><time>${fmtDate(ev.created_at)}</time>${esc(ev.message)}</div>`).join('')}</div></div>`;
      view.querySelectorAll('[data-sel]').forEach(b => b.addEventListener('click', () => { sel = +b.dataset.sel; render(); }));
      const ack = view.querySelector('[data-ack]');
      if (ack) ack.addEventListener('click', async () => { ack.disabled = true; try { await api(`/api/rescue/trips/${ack.dataset.ack}/ack`, {method: 'POST', pin}); load(); } catch (e) { toast(e.message); ack.disabled = false; } });
      drawMap();
    }

    function detail(x) {
      const g = x.guest, gps = x.last_lat != null;
      const p = pos(x);
      return `<div class="card stack">
        <div class="row between"><b style="font-size:22px;letter-spacing:-.02em">${esc(g.full_name)}</b><span class="chip st-${esc(x.status)}">${esc(x.status_ru)}</span></div>
        <dl class="dl">
          <dt>Страна</dt><dd>${esc(g.country || '—')}</dd><dt>Паспорт</dt><dd class="mono">${esc(g.passport_no || '—')}</dd>
          <dt>Группа</dt><dd>${x.group_size} чел.</dd><dt>Маршрут</dt><dd>${esc(x.route.name)} (${esc(x.route.signal)})</dd>
          <dt>Срок</dt><dd>вышел ${fmtTime(x.start_at)}, вернуться до ${fmtTime(x.expected_return)}</dd>
          <dt>Точка</dt><dd class="mono">${p[0].toFixed(4)}, ${p[1].toFixed(4)} ${gps ? '· GPS ' + fmtTime(x.last_seen) : '· конец маршрута (нет GPS)'}</dd>
          <dt>Часы</dt><dd>${x.band ? `№ ${esc(x.band.id)} · 🔋 ${x.band.battery ?? '—'}%` : 'не выданы'}</dd>
          <dt>Экстренный</dt><dd>${esc(g.emergency_contact || '—')}</dd><dt>Медицина</dt><dd>${esc(g.medical || '—')}</dd>
          <dt>Хозяин</dt><dd>${esc(x.host.name)} · ${esc(x.host.phone || '—')}</dd>
          <dt>eQonaq / МЧС</dt><dd class="mono">${esc(x.eqonaq_ref || '—')} / ${esc(x.mchs_ref || '—')}</dd>
        </dl>
        ${['sos', 'alarm', 'late'].includes(x.status) ? `<button class="btn danger wide" data-ack="${x.id}" ${x.rescue_ack ? 'disabled' : ''}>${x.rescue_ack ? '🚑 Группа выслана' : 'Выслать группу'}</button>` : ''}
      </div>`;
    }

    async function initMap() {
      try {
        loadCss('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
        if (!window.L) await loadScript('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
        map = window.L.map('map', {zoomControl: true}).setView([43.0, 78.39], 11);
        window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 18, className: 'tiles-dark', attribution: '© OpenStreetMap'}).addTo(map);
        for (const r of data.routes) window.L.polyline(r.path, {color: '#7DA2FF', weight: 3, dashArray: '6 6'}).bindTooltip(r.name).addTo(map);
        layer = window.L.layerGroup().addTo(map);
        mapReady = true; drawMap();
      } catch (_) { $('#map').innerHTML = '<div class="card" style="margin:20px">Карта недоступна без интернета. Координаты — в карточке слева.</div>'; }
    }

    function drawMap() {
      if (!mapReady || !data) return;
      layer.clearLayers();
      for (const x of data.trips) {
        const p = pos(x), hot = x.status === 'sos' || x.status === 'alarm';
        const m = window.L.circleMarker(p, {radius: hot ? 13 : 8, color: '#040817', weight: 2, fillColor: COLORS[x.status], fillOpacity: .95})
          .bindTooltip(`${x.guest.full_name}: ${x.status_ru}`).on('click', () => { sel = x.id; render(); });
        m.addTo(layer);
        if (hot) window.L.circle(p, {radius: 600, color: COLORS[x.status], weight: 1, fillOpacity: .12}).addTo(layer);
      }
      const cur = data.trips.find(t => t.id === sel);
      const keyF = cur ? cur.id + ':' + cur.status : '';
      if (cur && keyF !== flown) { flown = keyF; map.flyTo(pos(cur), cur.status === 'sos' || cur.status === 'alarm' ? 13 : 12, {duration: .8}); }
    }

    function start() {
      openStream('rescue', pin, m => {
        if (m.kind === 'event' && ['sos', 'alarm'].includes(m.event)) { beep(); toast(m.message); sel = m.trip_id || sel; }
        reload();
      }, setLive);
      load();
      timers.push(setInterval(load, 30000));
    }
    if (!pin) return pinForm('Панель спасателей', 'Демо-PIN: 112', p => { pin = p; store.set(pinKey, p); start(); });
    start();
  }

  // ================================================================ рейнджер: проверка билета офлайн
  async function ranger() {
    setBar('Рейнджер', '');
    let key = store.get('jq_pubkey');
    try { key = (await api('/api/ticket/pubkey')).key; store.set('jq_pubkey', key); } catch (_) {}
    view.innerHTML = `<main class="narrow stack fade-in">
      <div class="card stack"><h1 class="title">Проверка билета</h1>
        <p class="sub">Работает без интернета: подпись билета проверяется на телефоне.</p>
        <div class="row"><button class="btn dark" id="cam">📷 Сканировать QR</button><span class="hint" id="kst">${key ? '✓ Ключ проверки сохранён' : '⚠ Нет ключа: откройте страницу один раз с интернетом'}</span></div>
        <video id="vid" class="hide" playsinline muted style="width:100%;border-radius:16px;background:#000"></video>
        <label>Или вставьте код билета<textarea id="code" class="mono" placeholder="JQT1.…"></textarea></label>
        <button class="btn" id="chk">Проверить</button></div>
      <div id="res" role="status"></div></main>`;
    const show = (ok, d, why = '') => {
      $('#res').innerHTML = ok ? `<div class="sheet stack" style="outline:3px solid var(--lime)"><div class="row"><span class="tick">✓</span><b style="font-size:24px">Билет действителен</b></div>
        <dl class="dl"><dt>Гость</dt><dd>${esc(d.n)}${d.c ? ' · ' + esc(d.c) : ''}</dd><dt>Группа</dt><dd>${esc(d.g)} чел.</dd><dt>Маршрут</dt><dd>${esc(d.r)}</dd>
        <dt>Парк</dt><dd>${esc(d.p)}</dd><dt>Действует</dt><dd>${fmtDate(d.from)} — ${fmtDate(d.to)}</dd><dt>Билет №</dt><dd class="mono">${esc(d.t)}</dd></dl></div>`
        : `<div class="sheet stack" style="outline:3px solid var(--sos)"><b style="font-size:24px;color:#B91C1C">✕ Билет недействителен</b><p class="sub">${esc(why)}</p></div>`;
    };
    async function check(code) {
      code = code.trim();
      if (!key) return show(false, null, 'Нет ключа проверки на устройстве.');
      try {
        const [pre, body, sig] = code.split('.');
        if (pre !== 'JQT1' || !body || !sig) return show(false, null, 'Это не билет Jaqyn.');
        const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
        const pub = await crypto.subtle.importKey('raw', b64(key), {name: 'Ed25519'}, false, ['verify']);
        const ok = await crypto.subtle.verify({name: 'Ed25519'}, pub, b64(sig), b64(body));
        if (!ok) return show(false, null, 'Подпись не сходится — билет подделан или изменён.');
        const d = JSON.parse(new TextDecoder().decode(b64(body)));
        if (now() > d.to) return show(false, null, 'Срок действия билета истёк.');
        show(true, d);
      } catch (e) {
        // браузер без Ed25519 в WebCrypto: проверяем на сервере, если есть связь
        try { const r = await api('/api/ticket/verify', {method: 'POST', body: {code}}); show(true, r.ticket); }
        catch (e2) { show(false, null, e2.status ? 'Подпись не сходится.' : 'Этот браузер не умеет проверять подпись офлайн. Обновите браузер.'); }
      }
    }
    $('#chk').addEventListener('click', () => check($('#code').value));
    $('#cam').addEventListener('click', async () => {
      if (!('BarcodeDetector' in window)) return toast('Сканер QR не поддерживается этим браузером. Вставьте код вручную.');
      const vid = $('#vid');
      try {
        const stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment'}});
        vid.srcObject = stream; vid.classList.remove('hide'); await vid.play();
        const det = new BarcodeDetector({formats: ['qr_code']});
        const loop = async () => {
          if (!vid.srcObject) return;
          const codes = await det.detect(vid).catch(() => []);
          if (codes.length) { stream.getTracks().forEach(t => t.stop()); vid.srcObject = null; vid.classList.add('hide'); $('#code').value = codes[0].rawValue; check(codes[0].rawValue); return; }
          requestAnimationFrame(loop);
        };
        loop();
      } catch (_) { toast('Нет доступа к камере.'); }
    });
  }

  // ================================================================ главная
  function serverCard() {
    if (!NATIVE && !BASE) return '';
    return `<section class="card stack" id="srv"><div class="row between"><b>Сервер Jaqyn</b><span class="hint">${BASE ? esc(BASE.replace(/^https?:\/\//, '')) : 'не указан'}</span></div>
      <p class="hint">Адрес, где запущен сервер: туннель cloudflared, Render или IP ноутбука в той же Wi-Fi сети.</p>
      <form class="row" id="srvf"><input id="srvu" type="url" inputmode="url" placeholder="https://….trycloudflare.com" value="${esc(BASE)}" style="flex:1 1 220px" required>
      <button class="btn">Сохранить</button></form><p class="hint" id="srvs" role="status"></p></section>`;
  }
  function bindServer() {
    const f = document.getElementById('srvf');
    if (!f) return;
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const url = $('#srvu').value.trim().replace(/\/+$/, ''), st = $('#srvs');
      st.textContent = 'Проверяем…';
      try {
        const r = await fetch(url + '/healthz');
        if (!r.ok) throw new Error();
        BASE = url; store.set('jq_base', url); st.textContent = '✓ Сервер на связи';
        toast('Сервер сохранён'); setTimeout(route, 500);
      } catch (_) { st.textContent = 'Не удалось подключиться. Проверьте адрес и что сервер запущен.'; }
    });
  }

  function landing() {
    setBar('', '');
    view.innerHTML = `<main class="stack fade-in">
      <section class="hero-l"><span class="k">Демо для хакатона · Саты, Кольсай, Кайынды</span>
        <h1>Гость далеко в горах —<br><span>но всегда рядом</span></h1>
        <p class="sub" style="max-width:620px">Одно приложение для всех: гость регистрируется по QR, хозяин видит табло, спасатели — карту, рейнджер проверяет билет без интернета.</p></section>
      ${NATIVE && !BASE ? serverCard() : ''}
      <div class="roles">
        <a class="role glow" href="/g/saty1"><span class="arrow" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4h6v6" stroke="currentColor" stroke-width="1.8"/></svg></span><span class="k" style="color:rgba(255,255,255,.75)">По QR у хозяина</span><b>Я гость</b><span class="sub">Язык, паспорт, маршрут, оплата, офлайн-билет и SOS.</span></a>
        <a class="role" href="/host/saty1"><span class="arrow" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4h6v6" stroke="currentColor" stroke-width="1.8"/></svg></span><span class="k">PIN 1234</span><b>Я хозяин</b><span class="sub">Кто в горах, опоздания, тревоги, выдача часов.</span></a>
        <a class="role glow blue" href="/rescue"><span class="arrow" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4h6v6" stroke="currentColor" stroke-width="1.8"/></svg></span><span class="k" style="color:rgba(255,255,255,.75)">PIN 112</span><b>Спасатели МЧС</b><span class="sub">Карта, SOS с часов по LoRa, карточка человека.</span></a>
        <a class="role" href="/ranger"><span class="arrow" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4h6v6" stroke="currentColor" stroke-width="1.8"/></svg></span><span class="k">Работает офлайн</span><b>Рейнджер</b><span class="sub">Проверка подписи билета без связи.</span></a>
      </div>
      ${NATIVE ? '' : `<a class="role" href="/download" style="min-height:0;flex-direction:row;align-items:center;justify-content:space-between"><span><b style="margin:0">Скачать приложение</b><br><span class="sub">Android (APK) и iPhone</span></span><span class="arrow" aria-hidden="true">⬇</span></a>`}
      ${NATIVE && !BASE ? '' : serverCard()}</main>`;
    bindServer();
  }

  // ================================================================ страница скачивания
  function download() {
    setBar('Скачать', '');
    const ua = navigator.userAgent, ios = /iphone|ipad|ipod/i.test(ua), android = /android/i.test(ua);
    const apk = CFG.apk_url;
    const iosSteps = `<section class="sheet stack"><b style="font-size:20px">iPhone и iPad</b>
        <ol class="sub" style="margin:0;padding-left:20px;line-height:1.8">
          <li>Откройте эту страницу в <b>Safari</b>.</li>
          <li>Нажмите «Поделиться» (квадрат со стрелкой вверх).</li>
          <li>Выберите «На экран Домой» → «Добавить».</li></ol>
        <p class="hint">Jaqyn появится на экране с иконкой и откроется без адресной строки.</p></section>`;
    const androidCard = `<section class="sheet stack"><b style="font-size:20px">Android</b>
        ${apk ? `<a class="btn wide" href="${esc(apk)}" download>⬇ Скачать Jaqyn (APK)</a>
        <ol class="sub" style="margin:0;padding-left:20px;line-height:1.8">
          <li>Откройте скачанный файл <span class="mono">jaqyn.apk</span>.</li>
          <li>Разрешите установку из этого источника, если телефон спросит.</li>
          <li>Нажмите «Установить». Play Protect может предупредить о неизвестном разработчике — это тестовая сборка.</li></ol>`
          : `<p class="hint">APK ещё не опубликован. Администратору: задайте переменную JAQYN_APK_URL на сервере.</p>`}
        <button class="btn ghost wide hide" id="pwa">Установить без APK</button></section>`;
    view.innerHTML = `<main class="narrow stack fade-in">
      <section class="timer-card sheet"><span class="k">Приложение Jaqyn</span>
        <h1 class="title">Скачайте Jaqyn на телефон</h1>
        <p class="sub">Регистрация в горах, табло хозяина, SOS и билет, который работает без интернета.</p></section>
      ${NATIVE ? '<section class="card">Приложение уже установлено на этом телефоне ✓</section>' : (ios ? iosSteps + androidCard : androidCard + iosSteps)}
      <section class="card qrbox"><b>Скачать на другой телефон</b>
        <img src="${esc(U('/api/download-qr.svg'))}" alt="QR-код страницы скачивания">
        <span class="hint">Наведите камеру телефона на QR.</span></section></main>`;
    const pwa = document.getElementById('pwa');
    if (pwa && installEvt && !ios) {
      pwa.classList.remove('hide');
      pwa.addEventListener('click', async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; pwa.classList.add('hide'); });
    }
    if (!android && !ios) { /* компьютер: всё показано, QR для телефона ниже */ }
  }

  // ================================================================ маршрутизация
  async function route() {
    clearTimers(); closeStream(); document.body.classList.remove('night');
    try { CFG = await api('/api/config'); store.set('jq_cfg', CFG); } catch (_) { CFG = store.get('jq_cfg') || CFG; }
    if (NATIVE && !BASE) return landing();
    const p = location.pathname.split('/').filter(Boolean);
    if (p[0] === 'g' && p[1]) return guest(decodeURIComponent(p[1]));
    if (p[0] === 'host' && p[1]) return host(decodeURIComponent(p[1]));
    if (p[0] === 'rescue') return rescue();
    if (p[0] === 'ranger') return ranger();
    if (p[0] === 'download') return download();
    landing();
  }
  route();
  if (!NATIVE && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
