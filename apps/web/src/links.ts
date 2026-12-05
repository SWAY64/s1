// A link in a note that's only being shown (not edited) opens in a new tab and nothing else happens: the click
// doesn't also open the note for editing. Listened for before anything else on the page.
addEventListener('click', (e) => {
  const a = (e.target as Element | null)?.closest?.('a.s1-link');
  if (a && !a.closest('[contenteditable="true"]')) e.stopPropagation();
}, true);
