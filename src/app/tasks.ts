/** Ends the task: between two of them the page draws a frame and reads its messages. A timer would take its time while the page is hidden. */
export const nextTask = () => new Promise<void>(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(null);
});
