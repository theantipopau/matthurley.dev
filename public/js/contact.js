function initCopyEmail() {
  const copyEmailButton = document.getElementById('copy-email');
  if (!copyEmailButton || copyEmailButton.dataset.bound) return;
  copyEmailButton.dataset.bound = 'true';

  copyEmailButton.addEventListener('click', async () => {
    const email = 'matt@matthurley.dev';
    try {
      await navigator.clipboard.writeText(email);
      const originalText = copyEmailButton.textContent;
      copyEmailButton.textContent = 'Copied';
      setTimeout(() => {
        copyEmailButton.textContent = originalText;
      }, 1400);
      if (typeof window.mhTrack === 'function') {
        window.mhTrack('Email copy', { page: window.location.pathname });
      }
    } catch {
      copyEmailButton.textContent = email;
    }
  });
}

document.addEventListener('astro:page-load', initCopyEmail);
