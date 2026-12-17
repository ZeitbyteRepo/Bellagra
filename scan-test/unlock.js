async function openReview() {
  const hint = document.querySelector('#hint');
  const fragment = location.hash.slice(1);
  if (!/^[a-f0-9]{64}$/.test(fragment)) return;
  hint.textContent = 'Opening scan…';
  try {
    const bytes = Uint8Array.from(fragment.match(/../g), s => parseInt(s, 16));
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
    const response = await fetch('./review.bin?v=2', {redirect: 'error', signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('Unavailable');
    const data = new Uint8Array(await response.arrayBuffer());
    const clear = await crypto.subtle.decrypt({name:'AES-GCM', iv:data.slice(0,12)}, key, data.slice(12));
    const assets = JSON.parse(new TextDecoder().decode(clear));
    const frame = document.createElement('iframe');
    frame.title = 'Interactive room scan';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = assets.page;
    document.body.replaceChildren(frame);
  } catch {
    hint.textContent = 'Could not open this scan. Check your connection and reopen the full private link.';
  }
}
openReview();
