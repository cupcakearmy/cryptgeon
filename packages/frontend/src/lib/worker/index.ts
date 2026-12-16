import { wrap, type Remote } from 'comlink'

import CryptWorker from './worker?worker'
import type { packContent, unpackContent, NoteContent } from '@cryptgeon/shared'

export type WorkerHandle = {
	api: Remote<WorkerConract>
	terminate: () => void
}

function createWorkerHandle(): WorkerHandle {
	const worker = new CryptWorker()
	return { api: wrap<WorkerConract>(worker), terminate: () => worker.terminate() }
}

export function createWorker() {
	return createWorkerHandle().api
}

// unpackContent decompresses attacker-controlled data (lz4js hangs forever on
// some malformed frames), so decryption must be interruptible. The timeout
// kills the worker thread and surfaces as a decryption failure instead of a
// frozen tab.
export async function unpackWithTimeout(
	data: Uint8Array,
	key: Uint8Array,
	timeoutMs?: number
): Promise<NoteContent> {
	// The timeout exists to kill genuinely hanging decryptions, so it must
	// scale with the input: a large legitimate note on a slow device can need
	// far longer than a small one, while a hang is infinite either way.
	// Budget a 10s base plus ~200ms per MiB - even slow mobile devices
	// decrypt several MiB per second, so only a real hang can hit this.
	const budget = timeoutMs ?? 10_000 + Math.ceil(data.length / (1024 * 1024)) * 200
	const handle = createWorkerHandle()
	try {
		return await Promise.race([
			handle.api.unpack(data, key),
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('decryption timed out')), budget)
			),
		])
	} finally {
		handle.terminate()
	}
}

export type WorkerConract = {
	pack: typeof packContent
	unpack: typeof unpackContent
}
