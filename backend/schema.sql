-- Moon Coffee: esquema inicial PostgreSQL
-- Ejecutar una sola vez en la base de datos creada para este proyecto.

CREATE TABLE IF NOT EXISTS clientes (
  id BIGSERIAL PRIMARY KEY,
  nombre VARCHAR(120) NOT NULL,
  celular VARCHAR(30) NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (celular)
);

CREATE TABLE IF NOT EXISTS productos (
  id BIGSERIAL PRIMARY KEY,
  codigo VARCHAR(30) NOT NULL UNIQUE,
  nombre VARCHAR(80) NOT NULL,
  presentacion VARCHAR(30) NOT NULL,
  precio NUMERIC(10,2) NOT NULL CHECK (precio >= 0),
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pedidos (
  id BIGSERIAL PRIMARY KEY,
  codigo VARCHAR(24) NOT NULL UNIQUE,
  cliente_id BIGINT NOT NULL REFERENCES clientes(id),
  fecha TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  estado VARCHAR(24) NOT NULL DEFAULT 'Pendiente de confirmación'
    CHECK (estado IN ('Pendiente de confirmación','Confirmado','En preparación','Entregado','Cancelado')),
  total NUMERIC(10,2) NOT NULL CHECK (total >= 0),
  observaciones TEXT
);

CREATE TABLE IF NOT EXISTS detalle_pedidos (
  id BIGSERIAL PRIMARY KEY,
  pedido_id BIGINT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  producto_id BIGINT NOT NULL REFERENCES productos(id),
  cantidad INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(10,2) NOT NULL CHECK (precio_unitario >= 0),
  subtotal NUMERIC(10,2) NOT NULL CHECK (subtotal >= 0)
);

CREATE TABLE IF NOT EXISTS pagos (
  id BIGSERIAL PRIMARY KEY,
  pedido_id BIGINT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  monto NUMERIC(10,2) NOT NULL CHECK (monto > 0),
  fecha TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metodo VARCHAR(30) NOT NULL DEFAULT 'QR',
  tipo VARCHAR(30) NOT NULL DEFAULT 'Anticipo',
  referencia VARCHAR(120)
);

CREATE TABLE IF NOT EXISTS inventario (
  id BIGSERIAL PRIMARY KEY,
  producto_id BIGINT NOT NULL UNIQUE REFERENCES productos(id),
  cantidad_disponible INTEGER NOT NULL DEFAULT 0 CHECK (cantidad_disponible >= 0),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO productos (codigo,nombre,presentacion,precio) VALUES
 ('java-500','Java','½ kilo',120),
 ('java-1000','Java','1 kilo',210),
 ('geisha-500','Geisha','½ kilo',110),
 ('geisha-1000','Geisha','1 kilo',200),
 ('blend-1000','Blend','1 kilo',160)
ON CONFLICT (codigo) DO UPDATE SET nombre=EXCLUDED.nombre, presentacion=EXCLUDED.presentacion, precio=EXCLUDED.precio;

INSERT INTO inventario (producto_id,cantidad_disponible)
SELECT id, 0 FROM productos ON CONFLICT (producto_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_pedidos_fecha ON pedidos(fecha DESC);
CREATE INDEX IF NOT EXISTS idx_pedidos_cliente ON pedidos(cliente_id);
CREATE INDEX IF NOT EXISTS idx_pagos_pedido ON pagos(pedido_id);
ALTER TABLE clientes ALTER COLUMN nombre TYPE VARCHAR(120);
