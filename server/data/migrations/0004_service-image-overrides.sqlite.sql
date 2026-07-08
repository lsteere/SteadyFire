-- Add service_image column to device_service table for per-service overrides
ALTER TABLE device_service ADD COLUMN service_image text;

-- Add service_image column to endpoint_type_dict table for device-type level defaults
ALTER TABLE endpoint_type_dict ADD COLUMN service_image text;
