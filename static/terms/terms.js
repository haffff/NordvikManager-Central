// Fills in who runs this server (OPERATOR_NAME, OPERATOR_CONTACT, from /api/meta).
const place = document.getElementById('contact-text');

function contactLink(contact) {
  const a = document.createElement('a');
  a.textContent = contact;
  if (/^https:\/\//i.test(contact)) a.href = contact;
  else if (/^[^\s@]+@[^\s@]+$/.test(contact)) a.href = `mailto:${contact}`;
  else return contact;
  return a;
}

(async () => {
  let operator;
  try {
    operator = (await (await fetch('/api/meta')).json()).operator;
  } catch {
    place.textContent = "The contact couldn't be loaded. Please reload the page.";
    return;
  }
  const who = operator?.name ? `This server is run by ${operator.name}.` : '';
  if (operator?.contact) place.replaceChildren(`${who} Write to `.trimStart(), contactLink(operator.contact), '.');
  else place.textContent = `${who} Whoever runs this server hasn't given a contact yet.`.trimStart();
})();
