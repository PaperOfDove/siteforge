/* Must never execute inside the editing canvas. If it does, it marks the parent. */
window.__PAYLOAD_EXECUTED__ = true;
try { parent.__PAYLOAD_EXECUTED_IN_PARENT__ = true; } catch (e) {}
