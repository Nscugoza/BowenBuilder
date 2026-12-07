(function(){
  const host = window.BowenAssistantHost;
  const panel = document.getElementById('assistantPanel');
  const openButton = document.getElementById('openAssistant');
  if(!host || !panel || !openButton) return;

  const thread = document.getElementById('assistantThread');
  const form = document.getElementById('assistantCompose');
  const input = document.getElementById('assistantInput');
  const status = document.getElementById('assistantStatus');
  const mic = document.getElementById('assistantMic');
  const sendButton = document.getElementById('assistantSend');
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const state = { messages: [], busy: false, recognition: null, listening: false };

  function esc(value){
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  function pendingProposals(){
    return state.messages.flatMap(message => message.proposals || []).filter(proposal => proposal.status === 'pending');
  }
  function setStatus(text){
    status.textContent = text || '';
  }
  function whenLabel(proposal){
    const date = host.dateLabel(proposal.start_date);
    const end = proposal.end_date && proposal.end_date !== proposal.start_date ? ` → ${host.dateLabel(proposal.end_date)}` : '';
    const time = host.timeLabel(proposal.appointment_time ? `${proposal.appointment_time}:00` : '');
    return [date + end, time].filter(Boolean).join(' · ') || 'Date not set';
  }
  function card(proposal){
    const saved = proposal.status === 'saved';
    const cancelled = proposal.status === 'cancelled';
    const failed = proposal.status === 'error';
    const stateClass = saved ? 'is-saved' : cancelled ? 'is-cancelled' : '';
    const note = proposal.kind === 'add_note' ? `<div>${esc(proposal.notes)}</div>` : '';
    const footer = saved
      ? '<small>Saved to the schedule.</small>'
      : cancelled
        ? '<small>Cancelled. Nothing was changed.</small>'
        : failed
          ? `<small>${esc(proposal.error || 'Could not save.')}</small>`
          : `<div class="actions"><button class="primary" type="button" data-assistant-confirm="${esc(proposal.id)}">Confirm</button><button class="secondary" type="button" data-assistant-cancel="${esc(proposal.id)}">Cancel</button></div>`;
    return `<article class="assistant-card ${stateClass}" data-proposal="${esc(proposal.id)}">
      <strong>${esc(proposal.summary || 'Schedule change')}</strong>
      ${note}
      <dl>
        <dt>Lot</dt><dd>${esc(proposal.lot_label || 'Lot')}</dd>
        <dt>When</dt><dd>${esc(whenLabel(proposal))}</dd>
        <dt>Trade</dt><dd>${esc(proposal.crew || 'Not set')}</dd>
      </dl>
      ${footer}
    </article>`;
  }
  function render(){
    if(!state.messages.length){
      thread.innerHTML = '<div class="assistant-note">Ask to add, move, or note a schedule item. Example: schedule drywall on lot 87 Thursday morning.</div>';
      return;
    }
    thread.innerHTML = state.messages.map(message => {
      const cards = (message.proposals || []).map(card).join('');
      return `<div class="assistant-msg ${message.role === 'user' ? 'user' : 'assistant'}">${esc(message.content)}</div>${cards}`;
    }).join('');
    thread.scrollTop = thread.scrollHeight;
  }
  function findProposal(id){
    for(const message of state.messages){
      const proposal = (message.proposals || []).find(item => item.id === id);
      if(proposal) return proposal;
    }
    return null;
  }
  function openPanel(){
    if(document.getElementById('app')?.classList.contains('hidden')) return;
    panel.classList.remove('hidden');
    document.body.classList.add('assistant-open');
    render();
    input.focus();
  }
  function closePanel(){
    panel.classList.add('hidden');
    document.body.classList.remove('assistant-open');
    stopMic();
  }
  function stopMic(){
    state.listening = false;
    if(mic) mic.setAttribute('aria-pressed', 'false');
    if(state.recognition){
      try{ state.recognition.stop(); }catch(_){}
    }
  }
  function startMic(){
    if(!Speech) return;
    if(state.listening){
      stopMic();
      return;
    }
    const recognition = new Speech();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = 'en-US';
    state.recognition = recognition;
    recognition.onresult = event => {
      const said = Array.from(event.results).map(result => result[0]?.transcript || '').join(' ').trim();
      if(said) input.value = `${input.value} ${said}`.trim();
    };
    recognition.onerror = () => setStatus('Voice input stopped. You can keep typing.');
    recognition.onend = () => {
      state.listening = false;
      mic.setAttribute('aria-pressed', 'false');
    };
    state.listening = true;
    mic.setAttribute('aria-pressed', 'true');
    setStatus('Listening…');
    try{ recognition.start(); }
    catch(_){ setStatus('Voice input is not available in this browser.'); }
  }
  async function confirmProposal(proposal){
    if(!proposal || proposal.status !== 'pending' || state.busy) return;
    proposal.status = 'saving';
    render();
    try{
      await host.applyAssistantProposal(proposal);
      proposal.status = 'saved';
      setStatus('');
    }catch(error){
      proposal.status = 'error';
      proposal.error = error?.message || 'Could not save that change.';
    }
    render();
  }
  function cancelProposal(proposal){
    if(!proposal || proposal.status !== 'pending') return;
    proposal.status = 'cancelled';
    render();
  }
  async function sendText(text){
    const content = String(text || '').trim();
    if(!content || state.busy) return;
    const pending = pendingProposals();
    state.messages.push({ role: 'user', content, proposals: [] });
    input.value = '';
    if(/^(yes|yeah|yep|confirm|do it|save it|go ahead|ok|okay|sounds good)\.?$/i.test(content) && pending.length === 1){
      render();
      await confirmProposal(pending[0]);
      return;
    }
    if(/^(no|nope|cancel|never mind|nevermind)\.?$/i.test(content) && pending.length){
      pending.forEach(proposal => { proposal.status = 'cancelled'; });
      state.messages.push({ role: 'assistant', content: 'Cancelled. Nothing was changed.', proposals: [] });
      render();
      return;
    }
    state.busy = true;
    sendButton.disabled = true;
    setStatus('Looking that up…');
    render();
    try{
      const session = await host.session();
      const token = session?.access_token || '';
      if(!token) throw new Error('Sign in to BowenBuilder before using the assistant.');
      const response = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          messages: state.messages.filter(message => message.role === 'user' || message.role === 'assistant').slice(-8).map(message => ({
            role: message.role,
            content: message.content
          }))
        })
      });
      let data = {};
      try{ data = await response.json(); }catch(_){ data = {}; }
      if(!response.ok){
        throw new Error(data.message || 'The assistant could not answer just now. Nothing was changed.');
      }
      const proposals = Array.isArray(data.proposals) ? data.proposals.map(proposal => ({ ...proposal, status: 'pending' })) : [];
      state.messages.push({ role: 'assistant', content: data.reply || data.message || 'I prepared this change.', proposals });
      setStatus(proposals.length ? 'Review the card, then press Confirm or Cancel.' : '');
    }catch(error){
      state.messages.push({ role: 'assistant', content: error?.message || 'The assistant could not answer just now. Nothing was changed.', proposals: [] });
      setStatus('');
    }finally{
      state.busy = false;
      sendButton.disabled = false;
      render();
    }
  }

  if(Speech) mic.classList.remove('hidden');
  else setStatus('Voice input is not available in this browser. Typing still works.');
  openButton.addEventListener('click', openPanel);
  document.getElementById('assistantClose').addEventListener('click', closePanel);
  mic.addEventListener('click', startMic);
  form.addEventListener('submit', event => {
    event.preventDefault();
    stopMic();
    sendText(input.value);
  });
  thread.addEventListener('click', event => {
    const confirmId = event.target?.closest?.('[data-assistant-confirm]')?.dataset.assistantConfirm;
    const cancelId = event.target?.closest?.('[data-assistant-cancel]')?.dataset.assistantCancel;
    if(confirmId) confirmProposal(findProposal(confirmId));
    if(cancelId) cancelProposal(findProposal(cancelId));
  });
  document.addEventListener('keydown', event => {
    if(event.key !== 'Escape' || panel.classList.contains('hidden')) return;
    if(document.querySelector('dialog[open]')) return;
    closePanel();
  });
  render();
})();
