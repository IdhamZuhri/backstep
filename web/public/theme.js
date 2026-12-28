// Runs before the page is drawn, so a chosen theme never flashes.
try {
  const theme = localStorage.getItem('backstep-theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch {}
