import { EventEmitter } from 'node:events';

const platformEvents = new EventEmitter();
platformEvents.setMaxListeners(0);

export const publishPlatformChange = (change) => {
  platformEvents.emit('change', change);
};

export const subscribeToPlatformChanges = (listener) => {
  platformEvents.on('change', listener);
  return () => platformEvents.off('change', listener);
};
