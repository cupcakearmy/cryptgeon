import { expect, test } from '@playwright/test'
import { createNoteSuccessfully } from '../../utils'

test.describe('@web', () => {
  test('wrong password does not burn the note', async ({ page }) => {
    const text = 'retry-me plaintext'
    const password = 'correct-password'
    const link = await createNoteSuccessfully(page, { text, password, views: 1 })

    // Track how many views get consumed server-side.
    let consumes = 0
    await page.route('**/api/v3/notes/*', async (route) => {
      if (route.request().method() === 'DELETE') consumes += 1
      return route.continue()
    })

    await page.goto(link)
    await page.getByTestId('show-note-password').fill('wrong-password')
    await page.getByTestId('show-note-button').click()
    await expect(page.locator('main')).toContainText('wrong password')

    // Retrying with the correct password must still succeed, even though the
    // first (failed) attempt already consumed the only view.
    await page.getByTestId('show-note-password').fill(password)
    await page.getByTestId('show-note-button').click()
    const result = await page.getByTestId('result').locator('.note').innerText()
    expect(result).toContain(text)

    // Exactly one view was consumed: the retry decrypts locally instead of
    // hitting the server again.
    expect(consumes).toBe(1)
  })

  test('double submit does not consume multiple views', async ({ page }) => {
    const text = 'double-submit plaintext'
    const link = await createNoteSuccessfully(page, { text, views: 3 })

    let consumes = 0
    await page.route('**/api/v3/notes/*', async (route) => {
      if (route.request().method() === 'DELETE') consumes += 1
      return route.continue()
    })

    await page.goto(link)
    const button = page.getByTestId('show-note-button')
    await button.click()
    const result = await page.getByTestId('result').locator('.note').innerText()
    expect(result).toContain(text)
    expect(consumes).toBe(1)
  })
})
