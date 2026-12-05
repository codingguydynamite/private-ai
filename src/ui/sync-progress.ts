import * as vscode from "vscode";

export class SyncProgress {
	private finish?: () => void;

	constructor(private readonly title: string) {}

	async run<T>(work: () => Promise<T>): Promise<T> {
		this.start();
		try {
			return await work();
		} finally {
			this.stop();
		}
	}

	async pauseWhile<T>(prompt: () => Promise<T>): Promise<T> {
		this.stop();
		try {
			return await prompt();
		} finally {
			this.start();
		}
	}

	private start(): void {
		if (!vscode.window.withProgress) return;
		const done = new Promise<void>((resolve) => {
			this.finish = resolve;
		});
		void vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Window, title: this.title },
			() => done,
		);
	}

	private stop(): void {
		this.finish?.();
		this.finish = undefined;
	}
}
