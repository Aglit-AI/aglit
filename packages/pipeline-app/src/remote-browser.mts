// Legacy standalone pages defer to the normal Console's authenticated tool client.
const target = new URL('/?settings=pipelines', window.location.origin);
if (window.location.href !== target.href) window.location.replace(target.toString());
else {
  const message = document.createElement('p');
  message.textContent = 'Open Pipelines from Account settings in your Aglit Console.';
  document.body.replaceChildren(message);
}
