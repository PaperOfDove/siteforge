/* postMessage bridge shell for the opaque-origin fallback experiment (sandbox="allow-scripts"). */
(function () {
  var variant = document.body.getAttribute('data-variant') || 'unknown';
  var root = document.getElementById('sf-bridge-root');
  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'sf:ping') parent.postMessage({ type: 'sf:pong', variant: variant }, '*');
    if (msg.type === 'sf:render') {
      root.innerHTML = msg.html;
      parent.postMessage({ type: 'sf:rendered', variant: variant, blocks: root.querySelectorAll('[data-sf-block]').length }, '*');
    }
    if (msg.type === 'sf:select') {
      var el = root.querySelector('[data-sf-block="' + msg.block + '"]');
      if (el) {
        var old = document.getElementById('sf-bridge-overlay');
        if (old) old.remove();
        var r = el.getBoundingClientRect();
        var ov = document.createElement('div');
        ov.id = 'sf-bridge-overlay';
        ov.style.cssText = 'position:absolute;left:' + (r.left + scrollX) + 'px;top:' + (r.top + scrollY) + 'px;width:' + r.width + 'px;height:' + r.height + 'px;border:2px solid rgb(180,83,9);pointer-events:none;box-sizing:border-box;z-index:9999';
        document.body.appendChild(ov);
        parent.postMessage({ type: 'sf:selected', variant: variant, block: msg.block, rect: { x: r.x, y: r.y, width: r.width, height: r.height } }, '*');
      }
    }
    if (msg.type === 'sf:selftest') {
      var h = root.querySelector('[data-sf-block="hero"] h1');
      if (h) h.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  });
  document.addEventListener('click', function (ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-sf-block]') : null;
    if (t) parent.postMessage({ type: 'sf:click', variant: variant, block: t.getAttribute('data-sf-block') }, '*');
  });
  parent.postMessage({ type: 'sf:bridge-ready', variant: variant }, '*');
})();
