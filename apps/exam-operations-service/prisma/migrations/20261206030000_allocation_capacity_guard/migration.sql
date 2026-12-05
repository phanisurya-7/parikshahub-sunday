-- Enforce active-centre and totalCapacity invariants directly in PostgreSQL
-- so concurrent writers can never overbook a centre or allocate to an inactive centre.

CREATE OR REPLACE FUNCTION enforce_centre_allocation_capacity()
RETURNS TRIGGER AS $$
DECLARE
  v_total_capacity INTEGER;
  v_is_active BOOLEAN;
  v_existing_count INTEGER;
BEGIN
  IF NEW.allocation_status <> 'ALLOCATED' THEN
    RETURN NEW;
  END IF;

  SELECT total_capacity, is_active
  INTO v_total_capacity, v_is_active
  FROM "exam_centres"
  WHERE id = NEW.centre_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam centre % does not exist', NEW.centre_id;
  END IF;

  IF NOT v_is_active THEN
    RAISE EXCEPTION 'Cannot allocate candidate to inactive centre %', NEW.centre_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*)
  INTO v_existing_count
  FROM "centre_allocations"
  WHERE exam_id = NEW.exam_id
    AND centre_id = NEW.centre_id
    AND allocation_status = 'ALLOCATED'
    AND id <> NEW.id;

  IF v_existing_count >= v_total_capacity THEN
    RAISE EXCEPTION 'Centre % capacity (%) exceeded for exam %', NEW.centre_id, v_total_capacity, NEW.exam_id
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_enforce_centre_allocation_capacity
BEFORE INSERT OR UPDATE ON "centre_allocations"
FOR EACH ROW
EXECUTE FUNCTION enforce_centre_allocation_capacity();
