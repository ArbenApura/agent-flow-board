// M2 of FLOW-20261016-1456: an awaited action shows one toast for its whole life. A refused write shows the loading toast,
// then an error that stays until it is dismissed. (M1, a save on the tasks page, went with the tasks page.)
import { expect, test } from '@playwright/test';

const toasts = (page: import('@playwright/test').Page) => page.locator('[data-sonner-toast]');

test('M2 a refused write shows a loading toast, then an error that stays until dismissed', async ({
	page
}) => {
	await page.goto('/dev/gallery');
	await page.getByRole('button', { name: 'Refused promise toast' }).click();
	await expect(toasts(page).filter({ hasText: 'Saving...' })).toBeVisible();
	const err = toasts(page).filter({ hasText: 'You are not allowed to do that.' });
	await expect(err).toBeVisible();
	await page.mouse.move(0, 0);
	await page.waitForTimeout(6000);
	await expect(err).toBeVisible();
	await err.hover();
	await err.getByRole('button', { name: 'Close toast' }).click();
	await expect(err).toBeHidden();
});
