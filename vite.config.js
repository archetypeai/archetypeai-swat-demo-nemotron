import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// Vite handles Ctrl-C itself and exits before a signal handler in the app could
// finish, so cancel the server's Omega session as part of Vite's own shutdown,
// which waits for plugins to close. See getOmegaSession() in
// src/lib/server/newton.js.
const cancelOmegaSession = {
	name: 'cancel-omega-session',
	async closeBundle() {
		await globalThis.__swatOmegaSession?.close();
	}
};

export default defineConfig({ plugins: [tailwindcss(), sveltekit(), cancelOmegaSession] });
