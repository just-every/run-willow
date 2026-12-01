const form = document.querySelector('#passkey')
const button = form.querySelector('button')
const status = form.querySelector('[role="status"]')

async function post(action, body) {
  const response = await fetch(`${form.dataset.endpoint}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error((await response.json()).error)
  return response.json()
}

if (window.isSecureContext && window.PublicKeyCredential?.parseCreationOptionsFromJSON
  && PublicKeyCredential.parseRequestOptionsFromJSON && PublicKeyCredential.prototype.toJSON) {
  button.disabled = false
  form.addEventListener('submit', async event => {
    event.preventDefault()
    button.disabled = true
    status.textContent = 'Waiting for your browser’s passkey prompt…'
    try {
      const { ceremony, publicKey } = await post('options', {})
      const register = ceremony === 'register'
      const credential = register
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(publicKey) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey) })
      if (!credential) throw new Error('passkey_cancelled')
      await post('verify', credential.toJSON())
      if (register) window.location.reload()
      else window.location.assign(form.dataset.returnTo)
    } catch (error) {
      status.textContent = error.message === 'authentication_required'
        ? 'Your sign-in expired. Open a new sign-in link and try again.'
        : 'Willow could not complete the passkey check. Try again with the passkey you enrolled for this account.'
      button.disabled = false
    }
  })
} else {
  status.textContent = 'Open Willow in a current browser on a secure connection to use a passkey.'
}
