import { HttpError, jsonResponse, readJsonObject, requiredText } from "./http.js";

const SACRAMENTS = new Set([
  "Baptism",
  "First Holy Communion",
  "Confirmation",
  "Matrimony",
  "Anointing of the Sick",
]);

function optionalTextList(
  value: unknown,
  label: string,
  maximumItems: number,
  maximumLength: number,
): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new HttpError(400, `${label} must be a list with no more than ${maximumItems} items`);
  }
  return value.map((item, index) => requiredText(item, `${label} ${index + 1}`, maximumLength));
}

export async function handlePublicParishionerRegistration(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");

  const body = await readJsonObject(request);
  const fullName = requiredText(body.fullName, "Full name", 120);
  const familyName = requiredText(body.familyName, "Family name", 120);
  const houseAddress = requiredText(body.houseAddress, "House address", 300);
  const stateOfOrigin = requiredText(body.stateOfOrigin, "State of origin", 80);
  const localGovernmentArea = requiredText(body.localGovernmentArea, "Local government area", 100);
  const zone = requiredText(body.zone, "Zone", 80);
  const familyMembers = body.familyMembers === undefined || body.familyMembers === null
    ? []
    : (() => {
        if (!Array.isArray(body.familyMembers) || body.familyMembers.length > 30) {
          throw new HttpError(400, "Family members must be a list with no more than 30 items");
        }
        return body.familyMembers.map((member, index) => {
          if (!member || typeof member !== "object" || Array.isArray(member)) {
            throw new HttpError(400, `Family member ${index + 1} is invalid`);
          }
          const value = member as Record<string, unknown>;
          const gender = requiredText(value.gender, `Family member ${index + 1} gender`, 20);
          if (gender !== "Female" && gender !== "Male" && gender !== "Prefer not to say") {
            throw new HttpError(400, `Family member ${index + 1} gender is invalid`);
          }
          const role = requiredText(value.role, `Family member ${index + 1} role`, 30);
          if (!["Wife", "Husband", "Child", "Other"].includes(role)) {
            throw new HttpError(400, `Family member ${index + 1} role is invalid`);
          }
          return { name: requiredText(value.name, `Family member ${index + 1} name`, 120), gender, role };
        });
      })();
  const sacramentsReceived = optionalTextList(body.sacramentsReceived, "Sacrament", 5, 50);
  const profileImageId = body.profileImageId === undefined ? null : requiredText(body.profileImageId, "Profile image", 128);
  const sacramentCertificates = body.sacramentCertificates === undefined || body.sacramentCertificates === null
    ? []
    : (() => {
        if (!Array.isArray(body.sacramentCertificates) || body.sacramentCertificates.length > 5) {
          throw new HttpError(400, "Sacrament certificates must be a list with no more than 5 files");
        }
        return body.sacramentCertificates.map((certificate, index) => {
          if (!certificate || typeof certificate !== "object" || Array.isArray(certificate)) {
            throw new HttpError(400, `Sacrament certificate ${index + 1} is invalid`);
          }
          const value = certificate as Record<string, unknown>;
          const sacrament = requiredText(value.sacrament, `Certificate ${index + 1} sacrament`, 50);
          if (!SACRAMENTS.has(sacrament) || !sacramentsReceived.includes(sacrament)) {
            throw new HttpError(400, `Certificate ${index + 1} must match a selected sacrament`);
          }
          return {
            sacrament,
            mediaId: requiredText(value.mediaId, `Certificate ${index + 1} file`, 128),
          };
        });
      })();

  if (sacramentsReceived.some((sacrament) => !SACRAMENTS.has(sacrament))) {
    throw new HttpError(400, "One or more selected sacraments are invalid");
  }
  if (profileImageId) {
    const profileMedia = await env.PARISH_DB.prepare(
      "SELECT id FROM media WHERE id = ? AND category = 'Parishioner Profile'",
    ).bind(profileImageId).first<{ id: string }>();
    if (!profileMedia) throw new HttpError(400, "The profile image upload could not be found");
  }
  for (const certificate of sacramentCertificates) {
    const certificateMedia = await env.PARISH_DB.prepare(
      "SELECT id FROM media WHERE id = ? AND category = 'Sacrament Certificate'",
    ).bind(certificate.mediaId).first<{ id: string }>();
    if (!certificateMedia) throw new HttpError(400, `The certificate for ${certificate.sacrament} could not be found`);
  }

  const id = crypto.randomUUID();
  const registration = {
    fullName,
    familyName,
    houseAddress,
    stateOfOrigin,
    localGovernmentArea,
    familyMembers,
    sacramentsReceived: [...new Set(sacramentsReceived)],
    profileImageId,
    sacramentCertificates,
    zone,
  };
  const result = await env.PARISH_DB.prepare(
    "INSERT INTO records (resource, id, payload) VALUES ('parishioners', ?, ?)",
  )
    .bind(id, JSON.stringify(registration))
    .run();
  if (!result.success || result.meta.changes !== 1) {
    throw new Error("D1 failed to save the parishioner registration");
  }

  return jsonResponse(
    { registrationId: id, message: "Parishioner registration submitted successfully" },
    201,
  );
}
