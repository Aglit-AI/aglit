import { registerRootComponent } from 'expo';
import App from './App';

// Keep startup dependencies behind App's React refresh boundaries.
registerRootComponent(App);
