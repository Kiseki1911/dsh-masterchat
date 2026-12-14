// DSH Web loads ./client in a classic-script combo. Only register the factory here.
window.__ModuleLoader__.load({
  id: 'dsh-masterchat',
  factory() {
    'use strict';

    // A captain's turn can end while the scheduler is still working.
    function teamCards(rows, teams) {
      const latest = new Map(rows.filter(j => j.sessionId).map(j => [j.sessionId, j]));
      return rows.map(j => {
        if (!j.team || !j.sessionId || latest.get(j.sessionId) !== j || !['running','result','attention'].includes(j.status)) return j;
        const live = teams.filter(t => t.captainSessionId === j.sessionId);
        if (!live.length) return j;
        const pending = live.some(t => t.phase === 'staged' || t.halted || t.escalated);
        if (pending) return { ...j, status: 'attention' };
        // Only a plan reminder can be superseded by the live approval state.
        if (j.status === 'attention' && !j.planReminder) return j;
        const busy = live.some(t => !t.tasks?.length || t.tasks.some(task => !['completed','failed','cancelled'].includes(task.status)) ||
          t.members?.some(m => m.status === 'working' || ['working','running'].includes(m.activity)));
        if (busy) return { ...j, status: 'running' };
        if (live.some(t => t.tasks.some(task => task.status !== 'completed'))) return { ...j, status: 'attention' };
        return j;
      });
    }

    const labels = {
      routing: '分派中', chat: '对话', choose: '选工作区', starting: '启动中',
      running: '进行中', attention: '待处理', result: '有回报', error: '异常',
    };
    const time = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    });
    const titleOf = job => job.title || job.text || '未命名任务';
    const message = error => error?.message || error?.code || String(error);
    const isCard = job => job.status !== 'chat' && !job.dismissed;

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    // Only create known elements. Code spans and fences bypass Markdown parsing.
    const codeSpan = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
    function inline(parent, text) {
      let target = parent, strong, offset = 0;
      function prose(value) {
        const parts = value.split('**');
        target.append(parts[0]);
        for (const part of parts.slice(1)) {
          if (strong) {
            parent.append(strong);
            strong = null;
            target = parent;
          } else target = strong = el('strong');
          target.append(part);
        }
      }
      for (const match of text.matchAll(codeSpan)) {
        prose(text.slice(offset, match.index));
        target.append(el('code', '', match[2]));
        offset = match.index + match[0].length;
      }
      prose(text.slice(offset));
      if (strong) parent.append('**', ...strong.childNodes);
    }

    function cells(line) {
      const parts = [''];
      let offset = 0;
      function split(value) {
        const [first, ...rest] = value.split(/(?<!\\)\|/);
        parts[parts.length - 1] += first;
        parts.push(...rest);
      }
      for (const match of line.matchAll(codeSpan)) {
        split(line.slice(offset, match.index));
        parts[parts.length - 1] += match[0];
        offset = match.index + match[0].length;
      }
      split(line.slice(offset));
      if (!parts[0]?.trim()) parts.shift();
      if (!parts.at(-1)?.trim()) parts.pop();
      return parts.map(part => part.trim());
    }

    function renderReply(reply, body) {
      const fragment = document.createDocumentFragment();
      const lines = body.split(/\r?\n/);
      let list, paragraph;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const bullet = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.+)$/);
        if (bullet) {
          const tag = bullet[1] ? 'ol' : 'ul';
          if (list?.localName !== tag) {
            list = el(tag);
            if (bullet[1]) list.start = Number(bullet[1]);
            fragment.append(list);
          }
          const item = el('li');
          inline(item, bullet[2]);
          list.append(item);
          paragraph = null;
          continue;
        }
        list = null;
        const fence = line.match(/^ {0,3}(`{3,}|~{3,})/);
        const divider = lines[i + 1];
        if (fence) {
          const start = ++i, marker = fence[1];
          while (i < lines.length) {
            const close = lines[i].trim();
            if (close.startsWith(marker) && !close.split(marker[0]).join('')) break;
            i++;
          }
          const pre = el('pre');
          pre.append(el('code', '', lines.slice(start, i).join('\n')));
          fragment.append(pre);
        } else if (line.includes('|') && divider?.includes('|') && /-/.test(divider) &&
                   cells(divider).every(cell => /^:?-+:?$/.test(cell)) && cells(line).length === cells(divider).length) {
          const scroll = el('div', 'table-scroll'), table = el('table');
          function row(section, source, tag) {
            const tr = section.insertRow();
            for (const value of cells(source)) {
              const cell = el(tag);
              inline(cell, value);
              tr.append(cell);
            }
          }
          row(table.createTHead(), line, 'th');
          const rows = table.createTBody();
          i++;
          while (lines[i + 1]?.includes('|') && !/^\s*(`{3,}|~{3,})/.test(lines[i + 1])) row(rows, lines[++i], 'td');
          scroll.append(table);
          fragment.append(scroll);
        } else if (line.trim()) {
          if (!paragraph) fragment.append(paragraph = el('p'));
          else paragraph.append('\n');
          inline(paragraph, line);
          continue;
        }
        paragraph = null;
      }
      reply.replaceChildren(fragment);
    }

    function button(text, onClick, className, title) {
      const node = el('button', className, text);
      node.type = 'button';
      if (title) node.title = title;
      node.onclick = onClick;
      return node;
    }

    function apply(ctx) {
      ctx.effect(() => mount(ctx));
    }

    function mount(ctx) {
      const lifetime = new AbortController();
      const { signal } = lifetime;
      const host = el('div');
      host.id = 'dsh-masterchat';
      const root = host.attachShadow({ mode: 'open' });
      // All dynamic content (including model text and paths) uses textContent/value.
      root.innerHTML = template;
      const $ = id => root.getElementById(id);
      const panel = $('panel'), launch = $('launch'), list = $('list'), deck = $('deck');
      const input = $('input'), search = $('search'), send = $('send');
      const outbox = new Map(), rows = new Map(), busy = new Set(), drafts = new Map();
      let rev, jobs = [], workspaces = [], models = [], modelLabels = {};
      let rawJobs = [], teams = [];
      let history = false, following = null, syncing = false, requested = false;
      let noticeTimer, drag, handKey;
      (document.body || document.documentElement).append(host);

      async function rpc(method, request) {
        const timeout = AbortSignal.timeout(method === 'state' ? 12000 : 60000);
        const result = await ctx.connection.rpc.call('/api', 'masterchat/' + method,
          { args: { request } }, AbortSignal.any([signal, timeout]));
        if (!result.ok) throw result.error;
        return result.value;
      }

      // Serialize snapshots. A write during a slow poll needs one more read after it.
      async function sync() {
        if (signal.aborted) return;
        if (syncing) { requested = true; return; }
        syncing = true;
        try {
          const state = await rpc('state', rev === undefined ? {} : { rev });
          if (signal.aborted) return;
          if (typeof state?.rev !== 'string') throw new Error('状态响应缺少版本号');
          // Team changes do not increment the MasterChat revision. One same-origin
          // snapshot per poll, not one request per card. Keep last good data on timeout.
          const rows = state.jobs ?? rawJobs;
          if (rows.some(j => j.team && j.sessionId && !j.dismissed)) {
            try {
              const response = await fetch('/plugins/dsh-agent-teams/state?summary=1', {
                cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)])
              });
              if (response.ok) {
                const body = await response.json();
                if (Array.isArray(body?.teams) && body.teams.every(t => typeof t?.captainSessionId === 'string')) teams = body.teams;
              }
            } catch { /* Optional plugin or temporary network failure. */ }
          }
          if (signal.aborted) return;
          if (state.jobs) rawJobs = rows.slice().sort((a, b) => a.created - b.created);
          const next = teamCards(rawJobs, teams);
          if (state.rev !== rev || next.some((j, i) => j.status !== jobs[i]?.status)) {
            jobs = next;
            workspaces = state.workspaces ?? workspaces;
            models = state.models ?? models;
            modelLabels = state.modelLabels ?? modelLabels;
            for (const job of jobs) outbox.delete(job.id);
            if (following && !jobs.some(j => j.id === following && j.sessionId)) setFollow(null);
            render();
            rev = state.rev;
          }
          $('offline').hidden = true;
          launch.classList.remove('offline');
        } catch (error) {
          if (signal.aborted) return;
          $('offline').hidden = false;
          $('offline').textContent = '同步暂停，正在重试 · ' + message(error);
          launch.classList.add('offline');
        } finally {
          syncing = false;
          if (requested) { requested = false; void sync(); }
        }
      }

      function notice(text, failed = false) {
        clearTimeout(noticeTimer);
        $('notice').textContent = text;
        $('notice').classList.toggle('failed', failed);
        $('notice').hidden = false;
        noticeTimer = setTimeout(() => { $('notice').hidden = true; }, failed ? 9000 : 3500);
      }

      async function post(item) {
        item.status = 'sending';
        item.reply = '正在发送…';
        outbox.set(item.id, item);
        render();
        list.scrollTop = list.scrollHeight;
        try {
          await rpc('send', { id: item.id, text: item.text });
          item.reply = '已发送，等待同步…';
        } catch (error) {
          item.status = 'failed';
          item.reply = '未确认送达 · ' + message(error);
        }
        if (!signal.aborted) { render(); void sync(); }
      }

      async function act(id, action, fields = {}) {
        if (busy.has(id)) return;
        busy.add(id);
        render();
        try {
          const method = fields.recommend || fields.continueSession ? 'confirm' : 'act';
          await rpc(method, { id, action, ...fields });
          if (signal.aborted) return;
          if (action === 'follow') {
            if (following === id) { input.value = ''; setFollow(null); }
            drafts.delete(id);
            notice('已追加到原会话');
          } else if (action === 'dismiss') {
            notice('已收牌，可在历史中查看');
          } else {
            notice('已提交，等待会话启动');
          }
        } catch (error) {
          if (!signal.aborted) notice('操作未确认 · ' + message(error), true);
        } finally {
          busy.delete(id);
          if (!signal.aborted) { render(); void sync(); }
        }
      }

      async function openSession(id) {
        try {
          await ctx.uiWorkspace.openSession(id);
          fold();
        } catch (error) {
          notice('无法打开会话 · ' + message(error), true);
        }
      }

      function setFollow(id) {
        drafts.set(following, input.value);
        following = id;
        input.value = drafts.get(id) || '';
        $('target').hidden = !id;
        $('targetName').textContent = id ? '追加到 · ' + titleOf(jobs.find(j => j.id === id)) : '';
        input.placeholder = id ? '补充这条会话的需求…' : '发消息，或描述一个新任务…';
        send.textContent = id ? '追加' : '发送';
        updateInput();
        if (!panel.hidden) input.focus();
      }

      function updateInput() {
        input.readOnly = busy.has(following);
        send.disabled = input.readOnly || !input.value.trim();
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 104) + 'px';
      }

      function submit() {
        const text = input.value.trim();
        if (!text || input.readOnly) return;
        if (following) { void act(following, 'follow', { text }); return; }
        const id = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
        if (history) showHistory(false);
        input.value = '';
        updateInput();
        input.focus();
        void post({ id, text, created: Date.now() });
      }

      function chooser(job) {
        const box = el('div', 'choice');
        const workspace = el('select'), model = el('select'), path = el('input');
        const team = el('input'), note = el('small', '', '团队协作仍需按 DSH 原生流程确认。');
        workspace.setAttribute('aria-label', '选择工作区');
        workspace.add(new Option('请选择工作区', ''));
        path.placeholder = '输入已有目录的绝对路径';
        path.setAttribute('aria-label', '已有目录路径');
        path.spellcheck = false;
        path.hidden = true;
        const location = el('small');
        const toggle = button('注册已有目录', () => {
          path.hidden = !path.hidden;
          workspace.hidden = !path.hidden;
          toggle.textContent = path.hidden ? '注册已有目录' : '选择工作区';
          validate();
          (path.hidden ? workspace : path).focus();
        }, 'link');
        model.setAttribute('aria-label', '模型');
        model.add(new Option('默认模型', ''));
        team.type = 'checkbox';
        team.checked = Boolean(job.team);
        const teamLabel = el('label');
        teamLabel.append(team, '团队协作');
        const options = el('div', 'row');
        options.append(model, teamLabel);
        const switches = el('div', 'row');
        function addSwitch(text) {
          const label = el('label'), input = el('input');
          input.type = 'checkbox';
          input.setAttribute('role', 'switch');
          label.append(input, text);
          switches.append(label);
          return input;
        }
        const recommend = addSwitch('推荐模型'), resume = addSwitch('接续会话');
        const preference = el('div'), level = el('input'), caption = el('output');
        const scale = el('div', 'row');
        scale.append(el('small', '', '效率'), caption, el('small', '', '性能'));
        Object.assign(level, { type: 'range', min: '1', max: '5', step: '1', value: '3' });
        level.setAttribute('aria-label', '推荐模型档位');
        level.oninput = () => {
          const name = ['效率优先', '偏效率', '均衡', '偏性能', '性能优先'][level.valueAsNumber - 1];
          caption.textContent = level.value + ' / 5 · ' + name;
          level.setAttribute('aria-valuetext', caption.textContent);
        };
        level.oninput();
        preference.append(scale, level, el('small', '', '按需求、输出速度、Token 单价和跑分推荐；数据不足时保留兼容的手选模型，或提示重新选择。'));
        const resumeNote = el('small', '', '确认后优先接续同工作区、同需求的空闲会话。');
        const controls = el('div', 'row');
        const confirm = button('', () => {
          if (confirm.disabled) return;
          const settings = { team: team.checked };
          if (model.value) settings.model = model.value;
          if (recommend.checked) {
            settings.recommend = true;
            settings.level = level.valueAsNumber;
          }
          if (resume.checked) settings.continueSession = true;
          if (path.hidden) void act(job.id, 'choose', { ...settings, workspaceId: workspace.value });
          else void act(job.id, 'create', { ...settings, path: path.value.trim() });
        }, 'primary');
        controls.append(toggle, confirm);
        box.append(workspace, path, location, options, note, switches, preference, resumeNote, controls);
        function validate() {
          const selected = workspaces.find(w => w.id === workspace.value);
          location.textContent = path.hidden ? selected?.path || '' : '仅注册已有目录，不会创建文件夹。';
          location.hidden = !location.textContent;
          note.hidden = !team.checked;
          preference.hidden = !recommend.checked;
          resumeNote.hidden = !resume.checked;
          confirm.textContent = path.hidden ? '确认启动' : '注册并启动';
          confirm.disabled = busy.has(job.id) || (path.hidden ? !selected : !path.value.trim());
        }
        workspace.onchange = path.oninput = team.onchange = recommend.onchange = resume.onchange = validate;
        let lastOptions;
        function refresh(key) {
          if (key !== lastOptions) {
            const previous = workspace.value;
            const selectedModel = lastOptions === undefined ? job.model || '' : model.value;
            workspace.length = model.length = 1;
            for (const w of workspaces) workspace.add(new Option((w.title || w.id) + ' · ' + w.path, w.id));
            for (const id of models) {
              const label = modelLabels[id];
              model.add(new Option(label ? label + ' · ' + id : id, id));
            }
            workspace.value = previous;
            model.value = selectedModel;
            if (workspace.selectedIndex < 0) workspace.selectedIndex = 0;
            if (model.selectedIndex < 0) model.selectedIndex = 0;
            lastOptions = key;
          }
          for (const node of [workspace, path, toggle, model, team, recommend, resume, level]) node.disabled = busy.has(job.id);
          validate();
        }
        return { box, refresh };
      }

      function makeRow(job) {
        const node = el('article');
        node.dataset.id = job.id;
        node.tabIndex = -1;
        const question = el('div', 'question', job.text);
        const answer = el('div', 'answer');
        const meta = el('div', 'meta');
        const status = el('strong'), details = el('span'), stamp = el('time');
        meta.append(status, details, stamp);
        const reply = el('div', 'reply'), actions = el('div', 'actions');
        const decision = el('small');
        answer.append(meta, decision, reply, actions);
        node.append(question, answer);
        let choice, lastActions, lastBody;
        function update(j, optionKey) {
          node.dataset.status = j.status;
          if (question.textContent !== j.text) question.textContent = j.text;
          status.textContent = labels[j.status] || (j.status === 'sending' ? '发送中' : '待重试');
          details.textContent = [j.workspace || j.title, j.model, j.team && '团队', j.dismissed && '已收牌'].filter(Boolean).join(' · ');
          details.title = details.textContent;
          stamp.textContent = time.format(j.updated || j.created);
          const body = j.reply || (j.status === 'attention' ? '请打开原会话查看并处理。' : '');
          if (j.status === 'result') status.title = '收到会话回报，不代表任务已完成。';
          else status.removeAttribute('title');
          if (lastBody !== body) {
            renderReply(reply, body);
            lastBody = body;
          }
          reply.hidden = !body;
          decision.textContent = [j.modelReason, j.sessionReason].filter(Boolean).join(' · ');
          decision.hidden = !decision.textContent;
          if (j.status === 'choose') {
            if (!choice) { choice = chooser(j); actions.before(choice.box); }
            choice.refresh(optionKey);
          } else if (choice) { choice.box.remove(); choice = null; }
          const actionKey = JSON.stringify([j.status, j.sessionId, j.dismissed]);
          if (actionKey !== lastActions) {
            actions.replaceChildren();
            if (j.status === 'failed') {
              actions.append(button('重试发送', () => post(j)), button('移除', () => { outbox.delete(j.id); render(); }));
            } else if (!outbox.has(j.id)) {
              if (j.sessionId) {
                actions.append(button('打开会话 ↗', () => openSession(j.sessionId), 'link'));
                if (['result', 'error'].includes(j.status)) actions.append(button('追加需求', () => setFollow(j.id)));
              }
              if (isCard(j)) actions.append(button('收牌', () => act(j.id, 'dismiss'), 'dismiss', '仅收起手牌，不停止任务；可在历史中查看'));
            }
            lastActions = actionKey;
          }
          for (const action of actions.children) action.disabled = busy.has(j.id);
        }
        return { node, update };
      }

      function render() {
        const pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 36;
        const query = history ? search.value.trim().toLowerCase() : '';
        const visible = [...jobs, ...outbox.values()].filter(j => history
          ? !query || [j.title, j.text, j.reply, j.workspace, labels[j.status]].join(' ').toLowerCase().includes(query)
          : !j.dismissed);
        const optionKey = JSON.stringify([workspaces, models, modelLabels]);
        const retained = new Set([...jobs, ...outbox.values()].map(j => j.id));
        for (const id of rows.keys()) if (!retained.has(id)) rows.delete(id);
        // Keep focused selects and partially typed paths mounted across polls.
        let next = list.firstElementChild;
        for (const job of visible) {
          if (!rows.has(job.id)) rows.set(job.id, makeRow(job));
          const row = rows.get(job.id);
          row.update(job, optionKey);
          if (next !== row.node) list.insertBefore(row.node, next);
          next = row.node.nextElementSibling;
        }
        while (next) { const old = next; next = old.nextElementSibling; old.remove(); }
        $('empty').hidden = visible.length > 0;
        $('emptyTitle').textContent = history ? '没有匹配的记录' : '想聊什么，或做点什么？';
        $('emptyText').textContent = history ? '试试其他关键词。' : '可以连续发送。需要工作区时，你来选择。';
        const cards = jobs.filter(isCard).sort((a, b) => b.updated - a.updated);
        $('count').textContent = String(cards.length);
        $('count').hidden = !cards.length;
        host.classList.toggle('has-cards', !!cards.length);
        const hand = cards.slice(0, 5).reverse();
        if (cards.length > 5) hand[0] = null;
        const key = JSON.stringify([cards.length, ...hand.map(j => j && [j.id, j.status, titleOf(j)])]);
        if (key !== handKey) {
          handKey = key;
          renderHand(hand, cards.length);
        }
        send.disabled = busy.has(following) || !input.value.trim();
        input.readOnly = busy.has(following);
        if (pinned && !history && !panel.hidden) list.scrollTop = list.scrollHeight;
        clampPanel();
      }

      function renderHand(hand, total) {
        deck.replaceChildren(...hand.map((job, i) => {
          const pos = i - (hand.length - 1) / 2;
          const card = button('', () => job ? reveal(job.id) : showHistory(true), 'card',
            job ? labels[job.status] + ' · ' + titleOf(job) : '查看全部记录');
          card.style.setProperty('--tilt', pos * 7 + 'deg');
          card.style.setProperty('--drop', pos * pos * 3 + 'px');
          card.dataset.status = job?.status || 'chat';
          card.append(el('strong', '', job ? labels[job.status] : '+' + (total - 4)),
            el('span', '', job ? titleOf(job) : '全部记录'));
          return card;
        }));
      }

      function fold() {
        panel.hidden = true;
        launch.setAttribute('aria-expanded', 'false');
      }

      function expand() {
        const opening = panel.hidden;
        panel.hidden = false;
        launch.setAttribute('aria-expanded', 'true');
        updateInput();
        clampPanel();
        if (opening && !history) list.scrollTop = list.scrollHeight;
        (history ? search : input).focus();
      }

      function showHistory(value) {
        history = value;
        search.hidden = !value;
        search.value = '';
        $('history').textContent = value ? '返回对话' : '历史';
        $('title').textContent = value ? '全部记录' : 'MasterChat';
        expand();
        render();
        list.scrollTop = list.scrollHeight;
      }

      function reveal(id) {
        showHistory(false);
        const node = rows.get(id)?.node;
        if (!node) return;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: 'center' });
        node.animate([{ background: 'var(--wash)' }, { background: 'transparent' }], 1200);
      }

      function clampPanel(x = panel.offsetLeft, y = panel.offsetTop) {
        if (panel.hidden || (!drag && !panel.style.left)) return;
        const bottom = parseFloat(getComputedStyle(host).getPropertyValue('--bottom'));
        panel.style.left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8)) + 'px';
        panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - bottom)) + 'px';
      }
      $('grip').onpointerdown = e => {
        if (e.button !== 0) return;
        drag = [e.clientX - panel.offsetLeft, e.clientY - panel.offsetTop];
        $('grip').setPointerCapture(e.pointerId);
      };
      $('grip').onpointermove = e => { if (drag) clampPanel(e.clientX - drag[0], e.clientY - drag[1]); };
      $('grip').onlostpointercapture = () => { drag = null; };
      window.addEventListener('resize', () => clampPanel(), { signal });
      launch.onclick = () => panel.hidden ? expand() : fold();
      $('fold').onclick = fold;
      $('history').onclick = () => showHistory(!history);
      $('cancel').onclick = () => setFollow(null);
      search.oninput = render;
      input.oninput = updateInput;
      send.onclick = submit;
      root.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') { e.preventDefault(); fold(); launch.focus(); }
        if (e.target === input && e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat) submit();
        }
      });
      void sync();
      const timer = setInterval(sync, 2000);
      return () => {
        clearInterval(timer);
        clearTimeout(noticeTimer);
        lifetime.abort();
        host.remove();
      };
    }

    const template = `
      <style>
        :host {
          all: initial; position: fixed; inset: 0; z-index: 2147483000; pointer-events: none;
          font: 13px/1.6 var(--dsw-font-family, system-ui, 'Microsoft YaHei', sans-serif); color-scheme: light;
          --ink: #1c3041; --muted: #647687; --paper: #fff; --base: #f5f8fb; --line: #dce5eb;
          --brand: #146c6c; --wash: #d9f3ed; --blue: #3862ac; --amber: #985512; --red: #b94148;
          --shade: 0 16px 54px #102e4726, 0 2px 8px #132f4610;
          --bottom: 74px; --edge: 18px; color: var(--ink);
        }
        :host(.has-cards) { --bottom: 108px }
        @media (prefers-color-scheme: dark) {
          :host {
            color-scheme: dark; --ink: #e6eef4; --muted: #a2b3c2; --paper: #1d2b37; --base: #14202a;
            --line: #31424f; --brand: #69d6c6; --wash: #1c433f; --blue: #92baff; --amber: #ffbf78; --red: #ff9499;
            --shade: 0 16px 54px #0005, 0 2px 8px #0003;
          }
        }
        *, *::before, *::after { box-sizing: border-box }
        [hidden] { display: none !important }
        #panel, #launch, .card { position: absolute; pointer-events: auto; -webkit-app-region: no-drag }
        button, input, textarea, select { font: inherit; color: inherit; min-width: 0; border: 0 }
        button {
          padding: 5px 10px; white-space: nowrap; border-radius: 9px; cursor: pointer;
          background: var(--base); font-size: 12px; font-weight: 550; user-select: none;
          transition: background .16s, color .16s, transform .18s, filter .16s;
        }
        :focus-visible { outline: 2px solid var(--brand); outline-offset: 1px }
        button:not(:disabled):hover { background: var(--wash); color: var(--brand) }
        button:disabled { opacity: .46; cursor: not-allowed }
        button.link { color: var(--brand); background: transparent }
        button.primary { color: white; background: #136f6e; padding-inline: 16px }
        button.primary:not(:disabled):hover { color: white; background: #0c8281 }
        input:not([type=checkbox]):not([type=range]), select {
          border: 1px solid var(--line); background: var(--paper); padding: 7px 8px; border-radius: 9px;
        }
        select { text-overflow: ellipsis; cursor: pointer }
        input[type=checkbox] { accent-color: #136f6e; margin: 0 6px 0 0 }
        .row, .actions, .meta, label { display: flex; align-items: center; gap: 7px }
        .row { justify-content: space-between }
        small, time { font-size: 11px; color: var(--muted) }
        #panel {
          right: var(--edge); bottom: var(--bottom); width: min(406px, 100vw - 2 * var(--edge));
          height: min(618px, 100dvh - var(--bottom) - 12px); border: 1px solid var(--line);
          background: var(--base); box-shadow: var(--shade); border-radius: 22px; overflow: hidden;
          display: flex; flex-direction: column; isolation: isolate; overflow-wrap: anywhere;
        }
        header { padding: 11px 14px 11px 18px; background: var(--paper); border-bottom: 1px solid var(--line) }
        #grip { display: flex; align-items: center; gap: 10px; flex: 1; cursor: grab; user-select: none; touch-action: none }
        #grip:active { cursor: grabbing }
        #grip b { font-size: 16px; letter-spacing: -.3px }
        #grip i { width: 12px; height: 16px; border-radius: 4px; background: #138b83; transform: rotate(12deg); box-shadow: -4px 2px #87dbca }
        #grip span { width: 22px; height: 9px; margin-inline: auto; background: radial-gradient(var(--muted) 1px, transparent 1px) 0 0/5px 5px; opacity: .45 }
        #fold { font: 20px/20px system-ui; padding-inline: 9px }
        #search, #notice, #offline { margin: 9px 12px 0; flex: none }
        #notice, #offline { font-size: 12px; padding: 6px 10px; border-radius: 9px; overflow: auto; max-height: 15%; user-select: text }
        #notice { color: var(--brand); background: var(--wash) }
        #offline, #notice.failed { color: var(--red); background: color-mix(in srgb, var(--red) 9%, var(--paper)) }
        #empty { flex: 1; min-height: 0; overflow: auto; display: grid; justify-items: center; align-content: safe center; gap: 6px; padding: 12px }
        #empty b { font-size: 16px }
        #empty span { color: var(--muted); font-size: 12px }
        .art { display: flex; align-items: center; height: 74px; margin-bottom: 6px }
        .art i { width: 44px; height: 57px; background: #f6b981; border: 2px solid var(--paper); border-radius: 10px; margin: -8px; transform: rotate(-20deg); box-shadow: 0 8px 18px #122d4519 }
        .art i:nth-child(2) { background: #89b3fa; transform: translateY(-7px) }
        .art i:last-child { background: linear-gradient(135deg,#35bbab,#10746f); transform: rotate(16deg); text-align: center; color: white; font-size: 26px; line-height: 52px }
        .art i:last-child::after { content: '✦' }
        #list { overflow: auto; flex: 1; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--line) transparent; padding: 0 13px; user-select: text }
        #list:empty { display: none }
        article { display: grid; gap: 9px; border-radius: 12px; padding: 6px 0; margin: 10px 0; scroll-margin-block: 10px; --tone: var(--brand) }
        [data-status=starting], [data-status=running], [data-status=routing] { --tone: var(--blue) }
        [data-status=attention], [data-status=choose] { --tone: var(--amber) }
        [data-status=error], [data-status=failed] { --tone: var(--red) }
        .question, .reply { font-size: 14px; line-height: 1.7 }
        .question, .reply p, .reply li { white-space: pre-wrap }
        .reply { color: var(--dsw-alias-label-primary, var(--ink)); background: var(--dsw-alias-bg-layer-1, var(--paper)) }
        .reply > * { margin: 0 }
        .reply > * + * { margin-top: .65em }
        .reply strong, .reply th { font-weight: 650 }
        .reply ul, .reply ol { padding-inline-start: 1.6em }
        .reply li + li { margin-top: .2em }
        .reply code { font: .91em/1.55 ui-monospace, Consolas, monospace }
        .reply pre, .reply :not(pre) > code, .reply th { background: color-mix(in srgb, currentColor 7%, transparent) }
        .reply :not(pre) > code { padding: .1em .3em; border-radius: 4px }
        .reply pre { padding: 10px; white-space: pre }
        .reply pre, .table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 8px }
        .reply table { border-collapse: collapse; width: 100%; font-size: 13px; text-align: left }
        .reply th, .reply td { min-width: 5em; padding: 5px 8px; vertical-align: top }
        .reply td { border-top: 1px solid var(--line) }
        .question { justify-self: end; max-width: 88%; background: var(--wash); border-radius: 16px 16px 3px 16px; padding: 8px 13px }
        .answer { min-width: 0; padding: 11px 12px; background: var(--paper); border-radius: 3px 15px 15px; border: 1px solid var(--line) }
        .meta { font-size: 11px; color: var(--muted) }
        .meta strong { flex: none; color: var(--tone); font-size: 12px }
        .meta strong::before { content: ''; display: inline-block; vertical-align: 2px; width: 6px; height: 6px; border-radius: 50%; background: currentColor; margin-right: 5px }
        .meta span, #targetName { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
        time { margin-left: auto; white-space: nowrap }
        .reply, .actions { margin-top: 8px }
        .actions { flex-wrap: wrap }
        .actions:empty { display: none }
        .dismiss { color: var(--muted); margin-left: auto }
        .choice { margin-top: 10px; display: flex; flex-direction: column; gap: 8px }
        .choice .row { flex-wrap: wrap }
        .choice input[type=range] { width: 100%; margin: 4px 0; accent-color: var(--brand); cursor: pointer }
        .choice output { color: var(--brand); font-size: 12px }
        .choice .row select { flex: 1 }
        label { gap: 0; flex: none; cursor: pointer; font-size: 12px }
        footer { background: var(--paper); border: 1px solid var(--line); border-radius: 15px; margin: 10px 12px 12px; padding: 10px; flex: none }
        footer:focus-within { border-color: var(--brand); box-shadow: 0 0 0 3px var(--wash) }
        #target { color: var(--brand); font-size: 12px; margin-bottom: 4px }
        #cancel { flex: none }
        textarea { display: block; width: 100%; padding: 1px 3px; margin-bottom: 6px; resize: none; background: transparent; outline: none !important; line-height: 21px; scrollbar-width: thin }
        #launch {
          display: flex; align-items: center; justify-content: center; gap: 7px; right: var(--edge); bottom: 17px;
          background: linear-gradient(120deg, #123f50, #116963); color: white; border-radius: 22px;
          font-size: 14px; letter-spacing: -.15px; height: 44px; padding-inline: 15px; box-shadow: 0 6px 18px #173f5247;
        }
        #launch:hover { transform: translateY(-2px); color: white; filter: brightness(1.13) }
        #launch.offline::before, #count { position: absolute; border-radius: 20px; box-shadow: 0 0 0 2px var(--base) }
        #launch.offline::before { content: ''; width: 10px; height: 10px; top: 0; left: 3px; background: #ec786b }
        #count { bottom: 29px; right: -3px; min-width: 20px; padding-inline: 5px; background: #a7f3df; color: #0d4844; font: bold 12px/20px system-ui }
        #deck { display: flex; width: max-content; position: absolute; right: 180px; bottom: 17px; align-items: end }
        #deck .card {
          position: relative; display: flex; flex-direction: column; gap: 7px;
          width: 92px; height: 76px; text-align: left; padding: 8px 7px; overflow: hidden; border-radius: 11px;
          background: linear-gradient(148deg, color-mix(in srgb, var(--tone, var(--brand)) 14%, var(--paper)), var(--paper));
          border: 1px solid color-mix(in srgb, var(--tone, var(--brand)) 34%, var(--paper)); box-shadow: -3px 4px 13px #102f4929;
          transform-origin: center bottom; transform: translateY(var(--drop)) rotate(var(--tilt)); color: var(--ink);
        }
        .card + .card { margin-left: -36px }
        .card strong { font-size: 11px; color: var(--tone, var(--brand)); letter-spacing: -.25px }
        .card span { font-size: 11px; white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-weight: 500 }
        #deck .card:hover, #deck .card:focus-visible { transform: translateY(-9px); z-index: 2 }
        @media (max-width: 550px) {
          :host { --edge: 10px }
          #launch { font-size: 0; gap: 0; width: 44px; padding: 0 }
          #launch svg { flex: none }
          #deck { right: 80px }
          #deck .card { width: 77px }
          .card + .card { margin-left: clamp(-52px, 25vw - 126px, -20px); flex: none }
        }
        @media (max-height: 490px) {
          header { padding-block: 4px }
          footer { margin-block: 5px; padding: 5px 8px }
          textarea { max-height: 32px }
          #panel:not([hidden]) + #deck { display: none }
          :host(.has-cards) { --bottom: 68px }
        }
        @media (prefers-reduced-motion: reduce) { button { transition: none } }
      </style>
      <section id="panel" aria-label="MasterChat" hidden>
        <header class="row">
          <div id="grip" title="拖动窗口"><i></i><b id="title">MasterChat</b><span></span></div>
          <button id="history">历史</button>
          <button id="fold" title="收起 MasterChat" aria-label="收起 MasterChat">−</button>
        </header>
        <input id="search" type="search" aria-label="搜索历史" placeholder="搜索消息、回报或工作区" hidden>
        <div id="offline" role="status" hidden></div>
        <div id="empty"><div class="art"><i></i><i></i><i></i></div>
          <b id="emptyTitle">正在同步…</b><span id="emptyText"></span></div>
        <div id="list" aria-label="消息记录" tabindex="0"></div>
        <div id="notice" role="status" hidden></div>
        <footer>
          <div id="target" class="row" hidden><span id="targetName"></span><button id="cancel">取消追加</button></div>
          <textarea id="input" rows="2" aria-label="输入消息" placeholder="发消息，或描述一个新任务…"></textarea>
          <div class="row"><small>Enter 发送 · Shift + Enter 换行</small><button class="primary" id="send" disabled>发送</button></div>
        </footer>
      </section>
      <div id="deck" role="group" aria-label="任务手牌"></div>
      <button id="launch" aria-controls="panel" aria-expanded="false" title="MasterChat">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/>
          <path d="M8 11h2m2 0h2m2 0h1"/>
        </svg>MasterChat<span id="count" hidden></span>
      </button>`;

    return { inject: ['connection', 'uiWorkspace'], apply };
  },
});
