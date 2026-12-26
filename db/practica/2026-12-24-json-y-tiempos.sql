-- Práctica del 24.12.2026. Ejecutar una consulta a la vez.

-- 1. Con error: usa la hora en que el dato LLEGÓ a la base.
select to_char(server_ts at time zone 'Europe/Berlin', 'HH24:MI:SS') as hora, type, verb_key, detail->>'ok' as acierto
from app.events
order by server_ts desc
limit 50;

-- 2. Correcta: usa la hora en que PASÓ.
select to_char(client_ts at time zone 'Europe/Berlin', 'HH24:MI:SS') as hora, type, verb_key, detail->>'ok' as acierto
from app.events
order by client_ts;

-- 3. ¿Qué verbos toman más tiempo? Abre el JSON y convierte a número.
select verb_key, count(*) as intentos,
       round(avg((detail->>'ms')::numeric) / 1000, 1) as segundos_promedio
from app.events
where type = 'answer'
group by verb_key
order by segundos_promedio desc;

-- 4. ¿Qué verbos fallo más? Mi primera versión terminaba en "having acierto = 'false'" y daba error:
--    having filtra grupos; para filtrar respuestas va where, o filter dentro del conteo.
with total_answer as (
  select verb_key, (detail->>'ok')::boolean as acierto
  from app.events
  where type = 'answer'
)
select verb_key,
       count(*) as intentos,
       count(*) filter (where acierto = false) as fallos
from total_answer
group by verb_key
order by fallos desc;

-- 5. RETO: porcentaje de fallos por verbo, con 3 intentos o más, del más difícil al más fácil.
