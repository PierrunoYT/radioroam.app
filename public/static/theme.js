(() => {
  let savedTheme = null;
  try { savedTheme = localStorage.getItem('radio-roam-theme'); } catch { /* storage unavailable */ }
  const theme = savedTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#171716' : '#e9e6e1';
})();
