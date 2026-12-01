export async function approvePolicy(api, version) {
  const review = await api('policy.preview', { version })
  return api('policy.approve', { version, review: review.id })
}
