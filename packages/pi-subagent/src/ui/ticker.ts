/** 统一动画定时器：多订阅者共享最小间隔。 */

import { SPINNER_TICK_MS } from "./spinner.ts";

export interface TickerHandle {

	unsubscribe(): void;
}

interface Entry {
	cb: () => void;
	intervalMs: number;
}

class Ticker {
	private readonly entries = new Map<object, Entry>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private cadenceMs: number | undefined;

	subscribe(cb: () => void, intervalMs: number = SPINNER_TICK_MS): TickerHandle {
		const key = {};
		this.entries.set(key, { cb, intervalMs });
		this.resync();
		let done = false;
		return {
			unsubscribe: () => {
				if (done) return;
				done = true;
				this.entries.delete(key);
				this.resync();
			},
		};
	}

	get subscriberCount(): number {
		return this.entries.size;
	}

	private resync(): void {
		let min: number | undefined;
		for (const { intervalMs } of this.entries.values()) {
			if (min === undefined || intervalMs < min) min = intervalMs;
		}
		if (min === undefined) {
			if (this.timer) {
				clearInterval(this.timer);
				this.timer = undefined;
				this.cadenceMs = undefined;
			}
			return;
		}
		if (this.timer && this.cadenceMs === min) return;
		if (this.timer) clearInterval(this.timer);
		this.cadenceMs = min;
		this.timer = setInterval(() => this.tick(), min);

		this.timer.unref?.();
	}

	private tick(): void {
		for (const { cb } of this.entries.values()) {
			try {
				cb();
			} catch {

			}
		}
	}
}

export const ticker = new Ticker();
