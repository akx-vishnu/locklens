export interface Sample {
  id: string;
  name: string;
  sql: string;
}

export const SAMPLES: Sample[] = [
  {
    id: 'outage',
    name: 'The harmless column',
    sql: `-- Looks instant. Run it while a report query is open and watch.
ALTER TABLE orders ADD COLUMN coupon_code text;
`,
  },
  {
    id: 'risky',
    name: 'Risky release',
    sql: `BEGIN;

ALTER TABLE orders
  ADD COLUMN public_id uuid DEFAULT gen_random_uuid();

CREATE INDEX orders_customer_idx ON orders (customer_id);

ALTER TABLE orders
  ADD CONSTRAINT orders_customer_fk
  FOREIGN KEY (customer_id) REFERENCES customers (id);

UPDATE orders SET status = 'new';

COMMIT;
`,
  },
  {
    id: 'safe',
    name: 'The careful version',
    sql: `SET lock_timeout = '2s';

ALTER TABLE orders ADD COLUMN public_id uuid;

CREATE INDEX CONCURRENTLY orders_customer_idx ON orders (customer_id);

ALTER TABLE orders
  ADD CONSTRAINT orders_customer_fk
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;

ALTER TABLE orders VALIDATE CONSTRAINT orders_customer_fk;
`,
  },
];
