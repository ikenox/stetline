import './style.css';

import { render } from 'solid-js/web';

import { App } from './app';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('no #root element');
}
render(() => <App />, root);
