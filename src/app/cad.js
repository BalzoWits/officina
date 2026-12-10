// Client del worker CAD: chiamate con promessa. Il worker si può fermare e riavviare
// (ricostruzioni troppo lunghe, ad esempio un STL enorme).
export class Cad {
  constructor(url) {
    this.url = url;
    this.seq = 0;
    this.pending = new Map();
    this.start();
  }
  start() {
    this.worker = new Worker(this.url, { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      if (data.ok) p.resolve(data.result); else p.reject(new Error(data.error));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || 'Errore del motore CAD'));
      this.pending.clear();
    };
  }
  call(cmd, args = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, cmd, args });
    });
  }
  /** Ferma il lavoro in corso e riparte da un motore nuovo (le chiamate in sospeso falliscono). */
  async restart() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('Ricostruzione interrotta'));
    this.pending.clear();
    this.start();
    await this.call('init');
  }
}
