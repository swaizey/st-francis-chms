ALTER TABLE media ADD COLUMN url TEXT;
UPDATE media
SET url = '/api/v1/media/' || id || '/file'
WHERE url IS NULL;

ALTER TABLE parishioner_registrations ADD COLUMN profile_image_url TEXT;
UPDATE parishioner_registrations
SET profile_image_url = (
  SELECT url FROM media WHERE media.id = parishioner_registrations.profile_image_id
)
WHERE profile_image_id IS NOT NULL;

ALTER TABLE parishioner_sacraments ADD COLUMN certificate_url TEXT;
UPDATE parishioner_sacraments
SET certificate_url = (
  SELECT url FROM media WHERE media.id = parishioner_sacraments.certificate_media_id
)
WHERE certificate_media_id IS NOT NULL;
