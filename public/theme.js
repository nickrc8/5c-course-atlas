// Applies the saved theme before first paint. A separate file so the page needs no inline script.
try {
  var t = JSON.parse(localStorage.getItem("atlas-v1") || "{}").state?.theme;
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch (e) {}
