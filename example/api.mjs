// Fake backend for the example app, with fixed latencies so every run has a known right answer.
//   node example/api.mjs        (port 8791)
import http from 'node:http';

const LATENCY = {order: 260, customer: 220, suggestions: 420, banner: 380};
const items = Array.from({length: 60}, (_, i) => ({id: i + 1, title: `Part ${String.fromCharCode(65 + (i % 26))}-${100 + i}`, qty: (i % 5) + 1, price: 12 + ((i * 37) % 90)}));

http.createServer((request, response) => {
  const {pathname} = new URL(request.url, 'http://localhost');
  const [, resource, id] = pathname.split('/');
  const bodies = {
    order: {id, number: `SO-${id}`, customerId: 77, items},
    customer: {id, name: 'Meridian Workshop Supply'},
    suggestions: {titles: ['Torque set', 'Gasket kit', 'Shim pack']},
    banner: {text: 'Free freight on orders over 500'},
  };
  setTimeout(() => {
    response.writeHead(bodies[resource] ? 200 : 404, {'Content-Type': 'application/json'});
    response.end(JSON.stringify(bodies[resource] ?? {}));
  }, LATENCY[resource] ?? 0);
}).listen(8791, () => console.log('Example API on http://localhost:8791'));
