class ListState {
	constructor(ctx) {
		this.ctx = ctx;
	}
	async list(signal) {
		signal?.throwIfAborted();
		const records = await this.ctx.sessionQuery.listSessions(signal);
		signal?.throwIfAborted();
		const items = [];
		const cold = [];
		for (const record of records) {
			signal?.throwIfAborted();
			const live = this.ctx.sessions.get(record.header.id);
			if (live !== void 0) items.push(this.summaryFor(live));
			else if (record.header.cwd !== void 0) cold.push(record);
		}
		for (const record of cold) {
			signal?.throwIfAborted();
			items.push(this.summarizeCold(record));
		}
		return items;
	}
	summaryFor(live) {
		return { sessionId: live.header.id, updatedAt: live.updatedAt };
	}
	summarizeCold(record) {
		return { sessionId: record.header.id, updatedAt: record.header.createdAt };
	}
}
class Remote {
	constructor(ctx, listState) {
		this.ctx = ctx;
		this.listState = listState;
	}
		async list(_request, signal) {
			return { items: (await this.listState.list(signal)).filter((item) => this.ctx.remoteAccess.allows({
				kind: "session",
				id: item.sessionId
			})) };
		}
}
export { ListState, Remote };
