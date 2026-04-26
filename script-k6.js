import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8000';
const ERROR_URL = __ENV.ERROR_URL || 'http://localhost:65535/fail';

const expectedOutcomeRate = new Rate('expected_outcome_rate');
const unexpectedEvents = new Counter('unexpected_events');

// Script de teste com mix de trafego para simular cenarios reais.
export const options = {
  scenarios: {
    realistic_mix: {
      executor: 'ramping-arrival-rate',
      startRate: 20,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 700,
      stages: [
        { target: 50, duration: '20s' },
        { target: 120, duration: '40s' },
        { target: 40, duration: '20s' },
        { target: 0, duration: '10s' },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.40'],
    'http_req_duration{type:success}': ['p(95)<1200'],
    expected_outcome_rate: ['rate>0.90'],
    checks: ['rate>0.85'],
  },
};

function randomInt(max) {
  return Math.floor(Math.random() * max);
}

// Fluxo principal de sucesso: rota valida retornando JSON.
function runSuccessFlow() {
  const res = http.get(`${BASE_URL}/json`, {
    timeout: '5s',
    tags: { flow: 'success_json', type: 'success' },
  });

  const ok = check(res, {
    'success_json: status 200': (r) => r.status === 200,
    'success_json: content-type json': (r) =>
      (r.headers['Content-Type'] || '').includes('application/json'),
  });

  expectedOutcomeRate.add(ok);
  if (!ok) {
    unexpectedEvents.add(1, { flow: 'success_json', status: String(res.status) });
  }
}

// Fluxo de erro esperado: solicita uma rota inexistente e valida 404.
function runNotFoundFlow() {
  const res = http.get(`${BASE_URL}/nao-existe-${randomInt(100000)}`, {
    timeout: '3s',
    tags: { flow: 'not_found', type: 'expected_error' },
  });

  const ok = check(res, {
    'not_found: status 404': (r) => r.status === 404,
  });

  expectedOutcomeRate.add(ok);
  if (!ok) {
    unexpectedEvents.add(1, { flow: 'not_found', status: String(res.status) });
  }
}

// Simula timeout no primeiro request e recuperacao via retry.
function runTimeoutAndRetryFlow() {
  const first = http.get(`${BASE_URL}/json`, {
    timeout: '1ms',
    tags: { flow: 'timeout_then_retry', type: 'expected_error' },
  });

  const timeoutExpected = check(first, {
    'timeout_then_retry: primeira chamada falhou': (r) => r.status === 0,
  });

  const retry = http.get(`${BASE_URL}/json`, {
    timeout: '5s',
    tags: { flow: 'timeout_then_retry', type: 'success' },
  });

  const retryOk = check(retry, {
    'timeout_then_retry: retry recuperou': (r) => r.status === 200,
  });

  const ok = timeoutExpected && retryOk;
  expectedOutcomeRate.add(ok);
  if (!ok) {
    unexpectedEvents.add(1, { flow: 'timeout_then_retry', status: String(retry.status) });
  }
}

// Simula falha de conexao para representar indisponibilidade de rede/servico.
function runNetworkFailureFlow() {
  const res = http.get(ERROR_URL, {
    timeout: '300ms',
    tags: { flow: 'network_failure', type: 'expected_error' },
  });

  const ok = check(res, {
    'network_failure: erro de conexao esperado': (r) => r.status === 0,
  });

  expectedOutcomeRate.add(ok);
  if (!ok) {
    unexpectedEvents.add(1, { flow: 'network_failure', status: String(res.status) });
  }
}

// Sorteia o fluxo com probabilidades para reproduzir mistura de trafego real.
export default function () {
  const draw = Math.random();

  if (draw < 0.6) {
    runSuccessFlow();
  } else if (draw < 0.75) {
    runNotFoundFlow();
  } else if (draw < 0.9) {
    runTimeoutAndRetryFlow();
  } else {
    runNetworkFailureFlow();
  }

  sleep(0.2 + Math.random() * 0.8);
}