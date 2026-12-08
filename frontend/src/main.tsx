import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { ApiProvider, createApi } from './api/client';
import { createIbgApi, IbgApiProvider } from './gateway/api';
import './styles/global.css';

const api = createApi();
const ibg = createIbgApi();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApiProvider api={api}>
      <IbgApiProvider api={ibg}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </IbgApiProvider>
    </ApiProvider>
  </StrictMode>,
);
