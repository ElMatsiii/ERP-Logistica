-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 009: Catálogo completo de regiones y comunas de Chile + coberturas y tarifas
--
-- Motivo:
--   Ventas / E-Commerce permite comprar desde cualquiera de las 346 comunas de Chile
--   (comunas-chile.json), mientras que logistica.log_comuna solo tenía 12 comunas
--   (6 de Coquimbo y 6 de RM). Los pedidos reales pagados desde regiones del norte
--   y sur (Arica, Calama, Antofagasta, Mejillones, Taltal, Ollagüe, Valparaíso,
--   Concepción, etc.) eran rechazados al sincronizar por comuna no registrada.
--
-- Garantías de seguridad e idempotencia:
--   - Solo escribe en el esquema logistica (log_region, log_comuna, log_cobertura, log_tarifa).
--   - Conserva intactos los IDs existentes en log_region (1..10) y log_comuna (101..106, 201..206).
--   - No modifica las coberturas de las 12 comunas base (Andacollo #105 y Paihuano #106
--     se mantienen con vigente = false como caso de prueba de comuna sin cobertura).
--   - Puede ejecutarse varias veces sin duplicar filas (ON CONFLICT / WHERE NOT EXISTS).
-- =============================================================================

BEGIN;

-- 1. Completar las 6 regiones restantes de Chile en logistica.log_region (1..10 ya existen)
INSERT INTO logistica.log_region (id, nombre) VALUES
  (11, 'Ñuble'),
  (12, 'La Araucanía'),
  (13, 'Los Ríos'),
  (14, 'Los Lagos'),
  (15, 'Aysén del General Carlos Ibáñez del Campo'),
  (16, 'Magallanes y Antártica Chilena')
ON CONFLICT (id) DO NOTHING;

SELECT setval(
  pg_get_serial_sequence('logistica.log_region', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_region), 1)
);

-- 2. Sincronizar secuencia de log_comuna por sobre los IDs base (206) antes de insertar
SELECT setval(
  pg_get_serial_sequence('logistica.log_comuna', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 206) FROM logistica.log_comuna), 206)
);

-- 3. Insertar las comunas faltantes de Chile (sin duplicar las 12 ya existentes)
INSERT INTO logistica.log_comuna (region_id, nombre)
SELECT v.region_id, v.nombre
FROM (VALUES
  (1, 'Arica'),
  (1, 'Camarones'),
  (1, 'Putre'),
  (1, 'General Lagos'),
  (2, 'Iquique'),
  (2, 'Alto Hospicio'),
  (2, 'Pozo Almonte'),
  (2, 'Camiña'),
  (2, 'Colchane'),
  (2, 'Huara'),
  (2, 'Pica'),
  (3, 'Antofagasta'),
  (3, 'Mejillones'),
  (3, 'Sierra Gorda'),
  (3, 'Taltal'),
  (3, 'Calama'),
  (3, 'Ollagüe'),
  (3, 'San Pedro de Atacama'),
  (3, 'Tocopilla'),
  (3, 'María Elena'),
  (4, 'Copiapó'),
  (4, 'Caldera'),
  (4, 'Tierra Amarilla'),
  (4, 'Chañaral'),
  (4, 'Diego de Almagro'),
  (4, 'Vallenar'),
  (4, 'Alto del Carmen'),
  (4, 'Freirina'),
  (4, 'Huasco'),
  (5, 'La Serena'),
  (5, 'Coquimbo'),
  (5, 'Andacollo'),
  (5, 'La Higuera'),
  (5, 'Paihuano'),
  (5, 'Vicuña'),
  (5, 'Illapel'),
  (5, 'Canela'),
  (5, 'Los Vilos'),
  (5, 'Salamanca'),
  (5, 'Ovalle'),
  (5, 'Combarbalá'),
  (5, 'Monte Patria'),
  (5, 'Punitaqui'),
  (5, 'Río Hurtado'),
  (6, 'Valparaíso'),
  (6, 'Casablanca'),
  (6, 'Concón'),
  (6, 'Juan Fernández'),
  (6, 'Puchuncaví'),
  (6, 'Quintero'),
  (6, 'Viña del Mar'),
  (6, 'Isla de Pascua'),
  (6, 'Los Andes'),
  (6, 'Calle Larga'),
  (6, 'Rinconada'),
  (6, 'San Esteban'),
  (6, 'La Ligua'),
  (6, 'Cabildo'),
  (6, 'Papudo'),
  (6, 'Petorca'),
  (6, 'Zapallar'),
  (6, 'Quillota'),
  (6, 'La Calera'),
  (6, 'Hijuelas'),
  (6, 'La Cruz'),
  (6, 'Nogales'),
  (6, 'San Antonio'),
  (6, 'Algarrobo'),
  (6, 'Cartagena'),
  (6, 'El Quisco'),
  (6, 'El Tabo'),
  (6, 'Santo Domingo'),
  (6, 'San Felipe'),
  (6, 'Catemu'),
  (6, 'Llay-Llay'),
  (6, 'Panquehue'),
  (6, 'Putaendo'),
  (6, 'Santa María'),
  (6, 'Quilpué'),
  (6, 'Limache'),
  (6, 'Olmué'),
  (6, 'Villa Alemana'),
  (8, 'Rancagua'),
  (8, 'Codegua'),
  (8, 'Coinco'),
  (8, 'Coltauco'),
  (8, 'Doñihue'),
  (8, 'Graneros'),
  (8, 'Las Cabras'),
  (8, 'Machalí'),
  (8, 'Malloa'),
  (8, 'Mostazal'),
  (8, 'Olivar'),
  (8, 'Peumo'),
  (8, 'Pichidegua'),
  (8, 'Quinta de Tilcoco'),
  (8, 'Rengo'),
  (8, 'Requínoa'),
  (8, 'San Vicente'),
  (8, 'Pichilemu'),
  (8, 'La Estrella'),
  (8, 'Litueche'),
  (8, 'Marchigüe'),
  (8, 'Navidad'),
  (8, 'Paredones'),
  (8, 'San Fernando'),
  (8, 'Chépica'),
  (8, 'Chimbarongo'),
  (8, 'Lolol'),
  (8, 'Nancagua'),
  (8, 'Palmilla'),
  (8, 'Peralillo'),
  (8, 'Placilla'),
  (8, 'Pumanque'),
  (8, 'Santa Cruz'),
  (9, 'Talca'),
  (9, 'Constitución'),
  (9, 'Curepto'),
  (9, 'Empedrado'),
  (9, 'Maule'),
  (9, 'Pelarco'),
  (9, 'Pencahue'),
  (9, 'Río Claro'),
  (9, 'San Clemente'),
  (9, 'San Rafael'),
  (9, 'Cauquenes'),
  (9, 'Chanco'),
  (9, 'Pelluhue'),
  (9, 'Curicó'),
  (9, 'Hualañé'),
  (9, 'Licantén'),
  (9, 'Molina'),
  (9, 'Rauco'),
  (9, 'Romeral'),
  (9, 'Sagrada Familia'),
  (9, 'Teno'),
  (9, 'Vichuquén'),
  (9, 'Linares'),
  (9, 'Colbún'),
  (9, 'Longaví'),
  (9, 'Parral'),
  (9, 'Retiro'),
  (9, 'San Javier'),
  (9, 'Villa Alegre'),
  (9, 'Yerbas Buenas'),
  (11, 'Chillán'),
  (11, 'Bulnes'),
  (11, 'Chillán Viejo'),
  (11, 'El Carmen'),
  (11, 'Pemuco'),
  (11, 'Pinto'),
  (11, 'Quillón'),
  (11, 'San Ignacio'),
  (11, 'Yungay'),
  (11, 'Quirihue'),
  (11, 'Cobquecura'),
  (11, 'Coelemu'),
  (11, 'Ninhue'),
  (11, 'Portezuelo'),
  (11, 'Ránquil'),
  (11, 'Treguaco'),
  (11, 'San Carlos'),
  (11, 'Coihueco'),
  (11, 'Ñiquén'),
  (11, 'San Fabián'),
  (11, 'San Nicolás'),
  (10, 'Concepción'),
  (10, 'Coronel'),
  (10, 'Chiguayante'),
  (10, 'Florida'),
  (10, 'Hualqui'),
  (10, 'Lota'),
  (10, 'Penco'),
  (10, 'San Pedro de La Paz'),
  (10, 'Santa Juana'),
  (10, 'Talcahuano'),
  (10, 'Tomé'),
  (10, 'Hualpén'),
  (10, 'Lebu'),
  (10, 'Arauco'),
  (10, 'Cañete'),
  (10, 'Contulmo'),
  (10, 'Curanilahue'),
  (10, 'Los Álamos'),
  (10, 'Tirúa'),
  (10, 'Los Ángeles'),
  (10, 'Antuco'),
  (10, 'Cabrero'),
  (10, 'Laja'),
  (10, 'Mulchén'),
  (10, 'Nacimiento'),
  (10, 'Negrete'),
  (10, 'Quilaco'),
  (10, 'Quilleco'),
  (10, 'San Rosendo'),
  (10, 'Santa Bárbara'),
  (10, 'Tucapel'),
  (10, 'Yumbel'),
  (10, 'Alto Biobío'),
  (12, 'Temuco'),
  (12, 'Carahue'),
  (12, 'Cunco'),
  (12, 'Curarrehue'),
  (12, 'Freire'),
  (12, 'Galvarino'),
  (12, 'Gorbea'),
  (12, 'Lautaro'),
  (12, 'Loncoche'),
  (12, 'Melipeuco'),
  (12, 'Nueva Imperial'),
  (12, 'Padre Las Casas'),
  (12, 'Perquenco'),
  (12, 'Pitrufquén'),
  (12, 'Pucón'),
  (12, 'Saavedra'),
  (12, 'Teodoro Schmidt'),
  (12, 'Toltén'),
  (12, 'Vilcún'),
  (12, 'Villarrica'),
  (12, 'Cholchol'),
  (12, 'Angol'),
  (12, 'Collipulli'),
  (12, 'Curacautín'),
  (12, 'Ercilla'),
  (12, 'Lonquimay'),
  (12, 'Los Sauces'),
  (12, 'Lumaco'),
  (12, 'Purén'),
  (12, 'Renaico'),
  (12, 'Traiguén'),
  (12, 'Victoria'),
  (13, 'Valdivia'),
  (13, 'Corral'),
  (13, 'Lanco'),
  (13, 'Los Lagos'),
  (13, 'Máfil'),
  (13, 'Mariquina'),
  (13, 'Paillaco'),
  (13, 'Panguipulli'),
  (13, 'La Unión'),
  (13, 'Futrono'),
  (13, 'Lago Ranco'),
  (13, 'Río Bueno'),
  (14, 'Puerto Montt'),
  (14, 'Calbuco'),
  (14, 'Cochamó'),
  (14, 'Fresia'),
  (14, 'Frutillar'),
  (14, 'Los Muermos'),
  (14, 'Llanquihue'),
  (14, 'Maullín'),
  (14, 'Puerto Varas'),
  (14, 'Castro'),
  (14, 'Ancud'),
  (14, 'Chonchi'),
  (14, 'Curaco de Vélez'),
  (14, 'Dalcahue'),
  (14, 'Puqueldón'),
  (14, 'Queilén'),
  (14, 'Quellón'),
  (14, 'Quemchi'),
  (14, 'Quinchao'),
  (14, 'Osorno'),
  (14, 'Puerto Octay'),
  (14, 'Purranque'),
  (14, 'Puyehue'),
  (14, 'Río Negro'),
  (14, 'San Juan de la Costa'),
  (14, 'San Pablo'),
  (14, 'Chaitén'),
  (14, 'Futaleufú'),
  (14, 'Hualaihué'),
  (14, 'Palena'),
  (15, 'Coyhaique'),
  (15, 'Lago Verde'),
  (15, 'Aysén'),
  (15, 'Cisnes'),
  (15, 'Guaitecas'),
  (15, 'Cochrane'),
  (15, 'O''Higgins'),
  (15, 'Tortel'),
  (15, 'Chile Chico'),
  (15, 'Río Ibáñez'),
  (16, 'Punta Arenas'),
  (16, 'Laguna Blanca'),
  (16, 'Río Verde'),
  (16, 'San Gregorio'),
  (16, 'Cabo de Hornos'),
  (16, 'Antártica'),
  (16, 'Porvenir'),
  (16, 'Primavera'),
  (16, 'Timaukel'),
  (16, 'Natales'),
  (16, 'Torres del Paine'),
  (7, 'Santiago'),
  (7, 'Cerrillos'),
  (7, 'Cerro Navia'),
  (7, 'Conchalí'),
  (7, 'El Bosque'),
  (7, 'Estación Central'),
  (7, 'Huechuraba'),
  (7, 'Independencia'),
  (7, 'La Cisterna'),
  (7, 'La Florida'),
  (7, 'La Granja'),
  (7, 'La Pintana'),
  (7, 'La Reina'),
  (7, 'Las Condes'),
  (7, 'Lo Barnechea'),
  (7, 'Lo Espejo'),
  (7, 'Lo Prado'),
  (7, 'Macul'),
  (7, 'Maipú'),
  (7, 'Ñuñoa'),
  (7, 'Pedro Aguirre Cerda'),
  (7, 'Peñalolén'),
  (7, 'Providencia'),
  (7, 'Pudahuel'),
  (7, 'Quilicura'),
  (7, 'Quinta Normal'),
  (7, 'Recoleta'),
  (7, 'Renca'),
  (7, 'San Joaquín'),
  (7, 'San Miguel'),
  (7, 'San Ramón'),
  (7, 'Vitacura'),
  (7, 'Puente Alto'),
  (7, 'Pirque'),
  (7, 'San José de Maipo'),
  (7, 'Colina'),
  (7, 'Lampa'),
  (7, 'Til Til'),
  (7, 'San Bernardo'),
  (7, 'Buin'),
  (7, 'Calera de Tango'),
  (7, 'Paine'),
  (7, 'Melipilla'),
  (7, 'Alhué'),
  (7, 'Curacaví'),
  (7, 'María Pinto'),
  (7, 'San Pedro'),
  (7, 'Talagante'),
  (7, 'El Monte'),
  (7, 'Isla de Maipo'),
  (7, 'Padre Hurtado'),
  (7, 'Peñaflor')
) AS v(region_id, nombre)
WHERE NOT EXISTS (
  SELECT 1
  FROM logistica.log_comuna c
  WHERE c.region_id = v.region_id
    AND lower(c.nombre) = lower(v.nombre)
);

SELECT setval(
  pg_get_serial_sequence('logistica.log_comuna', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_comuna), 1)
);

-- 4. Insertar coberturas vigentes (servicios 1 Chilexpress, 4 Starken, 7 Blue Express)
--    para todas las comunas nuevas (excluye las 12 base 101..106 y 201..206 para no alterar
--    casos de prueba como Andacollo y Paihuano sin cobertura vigente).
SELECT setval(
  pg_get_serial_sequence('logistica.log_cobertura', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_cobertura), 1)
);

INSERT INTO logistica.log_cobertura (servicio_id, comuna_id, vigencia_desde, vigencia_hasta, vigente)
SELECT s.id,
       c.id,
       TIMESTAMPTZ '2026-09-23 03:00:00+00',
       TIMESTAMPTZ '2027-12-31 23:59:59+00',
       true
FROM logistica.log_comuna c
JOIN logistica.log_servicio s ON s.id IN (1, 4, 7)
WHERE c.id NOT IN (101, 102, 103, 104, 105, 106, 201, 202, 203, 204, 205, 206)
  AND NOT EXISTS (
    SELECT 1
    FROM logistica.log_cobertura cob
    WHERE cob.servicio_id = s.id
      AND cob.comuna_id = c.id
  );

SELECT setval(
  pg_get_serial_sequence('logistica.log_cobertura', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_cobertura), 1)
);

-- 5. Insertar tarifas diferenciadas por macrozona para las comunas nuevas
SELECT setval(
  pg_get_serial_sequence('logistica.log_tarifa', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_tarifa), 1)
);

INSERT INTO logistica.log_tarifa (
  servicio_id,
  comuna_id,
  peso_desde_kg,
  peso_hasta_kg,
  precio_base,
  precio_kg_adicional,
  vigencia_desde,
  vigencia_hasta
)
SELECT s.id AS servicio_id,
       c.id AS comuna_id,
       0::numeric AS peso_desde_kg,
       CASE s.id
         WHEN 1 THEN 3::numeric
         WHEN 4 THEN 5::numeric
         ELSE 2::numeric
       END AS peso_hasta_kg,
       CASE
         -- Región Metropolitana
         WHEN c.region_id = 7 THEN
           CASE s.id WHEN 1 THEN 3900 WHEN 4 THEN 3600 ELSE 3500 END
         -- Zona Centro (Coquimbo, Valparaíso, O'Higgins, Maule)
         WHEN c.region_id IN (5, 6, 8, 9) THEN
           CASE s.id WHEN 1 THEN 4700 WHEN 4 THEN 4300 ELSE 4000 END
         -- Norte Grande / Atacama y Centro-Sur (Arica, Tarapacá, Antofagasta, Atacama, Biobío, Ñuble, Araucanía)
         WHEN c.region_id IN (1, 2, 3, 4, 10, 11, 12) THEN
           CASE s.id WHEN 1 THEN 5800 WHEN 4 THEN 5200 ELSE 4900 END
         -- Zona Sur y Austral (Los Ríos, Los Lagos, Aysén, Magallanes)
         ELSE
           CASE s.id WHEN 1 THEN 7500 WHEN 4 THEN 6900 ELSE 6400 END
       END::numeric AS precio_base,
       CASE
         WHEN c.region_id = 7 THEN
           CASE s.id WHEN 1 THEN 900 WHEN 4 THEN 850 ELSE 800 END
         WHEN c.region_id IN (5, 6, 8, 9) THEN
           CASE s.id WHEN 1 THEN 1200 WHEN 4 THEN 1100 ELSE 1000 END
         WHEN c.region_id IN (1, 2, 3, 4, 10, 11, 12) THEN
           CASE s.id WHEN 1 THEN 1400 WHEN 4 THEN 1250 ELSE 1150 END
         ELSE
           CASE s.id WHEN 1 THEN 1800 WHEN 4 THEN 1600 ELSE 1500 END
       END::numeric AS precio_kg_adicional,
       TIMESTAMPTZ '2026-09-23 03:00:00+00' AS vigencia_desde,
       TIMESTAMPTZ '2027-12-31 23:59:59+00' AS vigencia_hasta
FROM logistica.log_comuna c
JOIN logistica.log_servicio s ON s.id IN (1, 4, 7)
WHERE c.id NOT IN (101, 102, 103, 104, 105, 106, 201, 202, 203, 204, 205, 206)
  AND NOT EXISTS (
    SELECT 1
    FROM logistica.log_tarifa t
    WHERE t.servicio_id = s.id
      AND t.comuna_id = c.id
  );

SELECT setval(
  pg_get_serial_sequence('logistica.log_tarifa', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM logistica.log_tarifa), 1)
);

COMMIT;
