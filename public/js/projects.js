// Project filtering: keyword search + category chips.
// Applies to both the case-study sections (.project-grid) and the
// "Also Shipped" spotlight cards, with a shared empty state.

function initProjectFilter() {
  const projectFilter = document.getElementById('project-filter');
  if (!projectFilter) return;

  const clearFilter = document.getElementById('clear-project-filter');
  const chips = Array.from(document.querySelectorAll('.chip[data-chip]'));
  const projectSections = Array.from(document.querySelectorAll('.project-grid'));
  const spotlightItems = Array.from(document.querySelectorAll('.spotlight-project'));
  const spotlightSection = document.getElementById('also-shipped');
  const emptyState = document.getElementById('project-filter-empty');
  const url = new URL(window.location.href);

  let activeCategory = 'all';

  const matches = (textEl, query, category, categoryEl = textEl) => {
    const categories = (categoryEl.getAttribute('data-category') || '').split(/\s+/).filter(Boolean);
    const categoryOk = category === 'all' || categories.includes(category);
    if (!categoryOk) return false;
    if (!query) return true;
    const haystack = ((textEl.getAttribute('data-project') || '') + ' ' + textEl.textContent).toLowerCase();
    return haystack.includes(query);
  };

  const applyProjectFilter = () => {
    const query = projectFilter.value.toLowerCase().trim();
    let visible = 0;

    projectSections.forEach((section) => {
      const card = section.querySelector('.project-card');
      if (!card) return;
      const matched = matches(card, query, activeCategory, section);
      section.style.display = matched ? '' : 'none';
      if (matched) visible += 1;
    });

    // Hide a group heading entirely when every case study under it is filtered out.
    document.querySelectorAll('main .section').forEach((group) => {
      const grids = Array.from(group.querySelectorAll(':scope > .project-grid'));
      if (!grids.length) return;
      const anyVisible = grids.some((grid) => grid.style.display !== 'none');
      group.style.display = anyVisible ? '' : 'none';
    });

    let visibleSpotlights = 0;
    spotlightItems.forEach((item) => {
      const matched = matches(item, query, activeCategory);
      item.style.display = matched ? '' : 'none';
      if (matched) visibleSpotlights += 1;
    });

    if (spotlightSection) {
      spotlightSection.style.display = visibleSpotlights > 0 ? '' : 'none';
    }

    if (emptyState) {
      emptyState.classList.toggle('show', visible === 0 && visibleSpotlights === 0);
    }

    if (query) {
      url.searchParams.set('q', query);
    } else {
      url.searchParams.delete('q');
    }
    window.history.replaceState({}, '', url.toString());
  };

  const existingQuery = url.searchParams.get('q');
  if (existingQuery) {
    projectFilter.value = existingQuery;
  }
  projectFilter.addEventListener('input', applyProjectFilter);

  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      activeCategory = chip.getAttribute('data-chip') || 'all';
      chips.forEach((other) => {
        other.setAttribute('aria-pressed', String(other === chip));
      });
      applyProjectFilter();
    });
  });

  if (clearFilter) {
    clearFilter.addEventListener('click', () => {
      projectFilter.value = '';
      activeCategory = 'all';
      chips.forEach((chip) => {
        chip.setAttribute('aria-pressed', String(chip.getAttribute('data-chip') === 'all'));
      });
      applyProjectFilter();
      projectFilter.focus();
    });
  }

  applyProjectFilter();
}

// Proof figure lightbox: click, Enter or Space on a figure opens the full-size
// image in a modal dialog with its caption. Esc or the Close button dismisses it.
let lightbox = null;

function ensureLightbox() {
  if (lightbox && lightbox.dialog.isConnected) return lightbox;

  const existing = document.getElementById('proof-lightbox');
  const dialog = existing || document.createElement('dialog');
  if (!existing) {
    dialog.id = 'proof-lightbox';
    dialog.className = 'lightbox';
    dialog.setAttribute('aria-label', 'Enlarged proof image');
    dialog.innerHTML =
      '<figure class="lightbox-inner">' +
        '<button type="button" class="lightbox-close"><span aria-hidden="true">✕</span> Close</button>' +
        '<img class="lightbox-img" alt="">' +
        '<figcaption class="lightbox-caption"><span class="proof-label"></span><span class="lightbox-text"></span></figcaption>' +
      '</figure>';
    document.body.appendChild(dialog);
  }

  lightbox = {
    dialog,
    image: dialog.querySelector('.lightbox-img'),
    caption: dialog.querySelector('.lightbox-caption'),
    label: dialog.querySelector('.proof-label'),
    text: dialog.querySelector('.lightbox-text'),
    close: dialog.querySelector('.lightbox-close'),
    trigger: null
  };

  lightbox.close.addEventListener('click', closeLightbox);
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeLightbox();
  });
  // Esc fires cancel on a modal dialog: close it ourselves so cleanup runs
  // at once, without waiting for the queued close/toggle events.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeLightbox();
  });
  dialog.addEventListener('close', finishLightboxClose);
  dialog.addEventListener('toggle', () => {
    if (!dialog.open) finishLightboxClose();
  });
  return lightbox;
}

function finishLightboxClose() {
  // Ignore a queued close/toggle event if the dialog has already reopened.
  if (lightbox && lightbox.dialog.open) return;
  document.documentElement.classList.remove('lightbox-open');
  if (lightbox && lightbox.trigger && lightbox.trigger.isConnected) {
    const trigger = lightbox.trigger;
    lightbox.trigger = null;
    trigger.focus();
  }
}

function closeLightbox() {
  if (!lightbox || !lightbox.dialog.open) return;
  lightbox.dialog.close();
  finishLightboxClose();
}

function openLightbox(image, figure, trigger) {
  const box = ensureLightbox();
  box.image.src = image.currentSrc || image.src;
  box.image.alt = image.alt || '';
  box.image.width = image.naturalWidth || Number(image.getAttribute('width')) || 0;
  box.image.height = image.naturalHeight || Number(image.getAttribute('height')) || 0;

  // Reuse the figure's own caption so the enlarged view says the same thing.
  const sourceCaption = figure ? figure.querySelector('figcaption') : null;
  let labelText = '';
  let captionText = '';
  if (sourceCaption) {
    const labelEl = sourceCaption.querySelector('.proof-label');
    labelText = labelEl ? labelEl.textContent.trim() : '';
    const copy = sourceCaption.cloneNode(true);
    copy.querySelectorAll('.proof-label').forEach((node) => node.remove());
    captionText = copy.textContent.replace(/\s+/g, ' ').trim();
  }
  box.label.textContent = labelText;
  box.label.hidden = !labelText;
  box.text.textContent = captionText;
  box.caption.hidden = !labelText && !captionText;

  box.trigger = trigger;
  document.documentElement.classList.add('lightbox-open');
  box.dialog.showModal();
  box.close.focus();
}

function initProofLightbox() {
  // A view transition can replace the body while the dialog is open.
  if (!document.querySelector('.lightbox[open]')) {
    document.documentElement.classList.remove('lightbox-open');
  }

  document.querySelectorAll('.proof-figure img').forEach((image) => {
    if (image.closest('.proof-zoom') || image.closest('a')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'proof-zoom';
    button.setAttribute('aria-haspopup', 'dialog');
    const alt = (image.getAttribute('alt') || '').trim();
    button.setAttribute('aria-label', alt ? `Enlarge image: ${alt}` : 'Enlarge image');
    image.parentNode.insertBefore(button, image);
    button.appendChild(image);
    button.addEventListener('click', () => {
      openLightbox(image, button.closest('.proof-figure'), button);
    });
  });
}

document.addEventListener('astro:page-load', initProjectFilter);
document.addEventListener('astro:page-load', initProofLightbox);
