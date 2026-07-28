export class SerialQueue {
  constructor() { this.tail = Promise.resolve(); }
  run(task) {
    const result = this.tail.catch(() => {}).then(task);
    this.tail = result.catch(() => {});
    return result;
  }
}
