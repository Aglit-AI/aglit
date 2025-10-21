import { registerRootComponent } from 'expo';
import App from './App';

if (typeof ErrorUtils !== 'undefined' && ErrorUtils.setGlobalHandler) {
  const originalHandler = ErrorUtils.getGlobalHandler?.();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    console.error('Unhandled JS exception', error, `isFatal: ${isFatal}`);
    if (originalHandler) {
      originalHandler(error, isFatal);
    }
  });
}

registerRootComponent(App);
