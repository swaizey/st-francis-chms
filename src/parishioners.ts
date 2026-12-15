import {
  HttpError,
  jsonResponse,
  normalizePhone,
  readJsonObject,
  requiredText,
} from "./http.js";

const SACRAMENTS = new Set([
  "Baptism",
  "First Holy Communion",
  "Confirmation",
  "Matrimony",
  "Anointing of the Sick",
]);

const SOCIETIES = new Set([
  "Men’s Society",
  "Women’s Society",
  "Youth Society",
  "Children’s Society",
  "Senior Citizens’ Society",
  "Prayer Group",
]);

const FAMILY_RELATIONSHIPS = new Set([
  "Child",
  "Mother",
  "Father",
  "Sister",
  "Brother",
  "Spouse",
  "Other",
]);

type FamilyMemberInput = {
  name: string;
  gender: string;
  role: string;
};

function optionalText(value: unknown, label: string, maximumLength: number): string | null {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return null;
  }
  return requiredText(value, label, maximumLength);
}

function textList(value: unknown, label: string, allowedValues: Set<string>, maximumItems: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new HttpError(400, `${label} must be a list with no more than ${maximumItems} items`);
  }
  const items = value.map((item, index) => {
    const text = requiredText(item, `${label} ${index + 1}`, 50);
    if (!allowedValues.has(text)) throw new HttpError(400, `${label} ${index + 1} is invalid`);
    return text;
  });
  if (new Set(items).size !== items.length) throw new HttpError(400, `${label} cannot contain duplicates`);
  return items;
}

function parseFamilyMembers(value: unknown): FamilyMemberInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 30) {
    throw new HttpError(400, "Family members must be a list with no more than 30 items");
  }

  return value.map((member, index) => {
    if (!member || typeof member !== "object" || Array.isArray(member)) {
      throw new HttpError(400, `Family member ${index + 1} is invalid`);
    }
    const input = member as Record<string, unknown>;
    const gender = requiredText(input.gender, `Family member ${index + 1} gender`, 20);
    if (!["Female", "Male", "Prefer not to say"].includes(gender)) {
      throw new HttpError(400, `Family member ${index + 1} gender is invalid`);
    }
    const role = requiredText(input.role, `Family member ${index + 1} role`, 30);
    if (!FAMILY_RELATIONSHIPS.has(role)) {
      throw new HttpError(400, `Family member ${index + 1} role is invalid`);
    }
    return {
      name: requiredText(input.name, `Family member ${index + 1} name`, 120),
      gender,
      role,
    };
  });
}

function validDateOfBirth(value: unknown): string {
  const date = requiredText(value, "Date of birth", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Date of birth is invalid");
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new HttpError(400, "Date of birth is invalid");
  }
  if (date > new Date().toISOString().slice(0, 10)) {
    throw new HttpError(400, "Date of birth cannot be in the future");
  }
  return date;
}

export async function handlePublicParishionerRegistration(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");

  const body = await readJsonObject(request);
  const fullName = requiredText(body.fullName, "Full name", 120);
  const phone = normalizePhone(body.phone);
  const houseAddress = requiredText(body.houseAddress, "Address", 300);
  const stateOfOrigin = requiredText(body.stateOfOrigin, "State of origin", 80);
  const localGovernmentArea = requiredText(body.localGovernmentArea, "Local government area", 100);
  const dateOfBirth = validDateOfBirth(body.dateOfBirth);
  const maritalStatus = requiredText(body.maritalStatus, "Marital status", 20);
  if (maritalStatus !== "Single" && maritalStatus !== "Married") {
    throw new HttpError(400, "Marital status must be Single or Married");
  }

  const familyName = requiredText(body.familyName, "Family name", 120);
  const roleInFamily = optionalText(body.roleInFamily, "Role in family", 80);
  const motherName = optionalText(body.motherName, "Mother's name", 120);
  const fatherName = optionalText(body.fatherName, "Father's name", 120);
  const familyMembers = parseFamilyMembers(body.familyMembers);

  if (maritalStatus === "Married") {
    if (!roleInFamily) throw new HttpError(400, "Role or position in the family is required");
    if (familyMembers.length === 0) throw new HttpError(400, "Add at least one family member");
  } else {
    if (!motherName && !fatherName) throw new HttpError(400, "Enter at least one parent's name");
    if (familyMembers.length > 0) throw new HttpError(400, "Family members can only be added for married registrations");
  }

  const sacramentsReceived = textList(body.sacramentsReceived, "Sacrament", SACRAMENTS, 5);
  const societies = textList(body.societies, "Society", SOCIETIES, SOCIETIES.size);
  const profileImageId = body.profileImageId === undefined || body.profileImageId === null
    ? null
    : requiredText(body.profileImageId, "Profile image", 128);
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
          const input = certificate as Record<string, unknown>;
          const sacrament = requiredText(input.sacrament, `Certificate ${index + 1} sacrament`, 50);
          if (!SACRAMENTS.has(sacrament) || !sacramentsReceived.includes(sacrament)) {
            throw new HttpError(400, `Certificate ${index + 1} must match a selected sacrament`);
          }
          return {
            sacrament,
            mediaId: requiredText(input.mediaId, `Certificate ${index + 1} file`, 128),
          };
        });
      })();

  let profileImageUrl: string | null = null;
  if (profileImageId) {
    const profileMedia = await env.PARISH_DB.prepare(
      "SELECT id, url FROM media WHERE id = ? AND category = 'Parishioner Profile'",
    ).bind(profileImageId).first<{ id: string; url: string }>();
    if (!profileMedia) throw new HttpError(400, "The profile image upload could not be found");
    profileImageUrl = profileMedia.url;
  }
  const certificatesWithUrls = await Promise.all(sacramentCertificates.map(async (certificate) => {
    const certificateMedia = await env.PARISH_DB.prepare(
      "SELECT id, url FROM media WHERE id = ? AND category = 'Sacrament Certificate'",
    ).bind(certificate.mediaId).first<{ id: string; url: string }>();
    if (!certificateMedia) {
      throw new HttpError(400, `The certificate for ${certificate.sacrament} could not be found`);
    }
    return { ...certificate, url: certificateMedia.url };
  }));

  const familyId = crypto.randomUUID();
  const registrationId = crypto.randomUUID();
  const registration = {
    fullName,
    phone,
    familyName,
    houseAddress,
    stateOfOrigin,
    localGovernmentArea,
    dateOfBirth,
    maritalStatus,
    roleInFamily,
    motherName: maritalStatus === "Single" ? motherName : null,
    fatherName: maritalStatus === "Single" ? fatherName : null,
    familyMembers,
    sacramentsReceived,
    societies,
    profileImageId,
    profileImageUrl,
    sacramentCertificates: certificatesWithUrls,
  };

  const statements = [
    env.PARISH_DB.prepare(
      "INSERT INTO families (id, family_name) VALUES (?, ?)",
    ).bind(familyId, familyName),
    env.PARISH_DB.prepare(
      `INSERT INTO parishioner_registrations
        (id, family_id, full_name, phone, house_address, state_of_origin, local_government_area,
         date_of_birth, marital_status, role_in_family, mother_name, father_name, profile_image_id,
         profile_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      registrationId,
      familyId,
      fullName,
      phone,
      houseAddress,
      stateOfOrigin,
      localGovernmentArea,
      dateOfBirth,
      maritalStatus,
      maritalStatus === "Married" ? roleInFamily : null,
      maritalStatus === "Single" ? motherName : null,
      maritalStatus === "Single" ? fatherName : null,
      profileImageId,
      profileImageUrl,
    ),
    env.PARISH_DB.prepare(
      `INSERT INTO family_members (id, family_id, parishioner_id, full_name, relationship, is_registrant)
       VALUES (?, ?, ?, ?, ?, 1)`,
    ).bind(
      crypto.randomUUID(),
      familyId,
      registrationId,
      fullName,
      maritalStatus === "Married" ? roleInFamily : "Registrant",
    ),
    env.PARISH_DB.prepare(
      "INSERT INTO records (resource, id, payload) VALUES ('parishioners', ?, ?)",
    ).bind(registrationId, JSON.stringify(registration)),
  ];

  if (maritalStatus === "Single") {
    if (motherName) {
      statements.push(env.PARISH_DB.prepare(
        `INSERT INTO family_members (id, family_id, full_name, gender, relationship)
         VALUES (?, ?, ?, NULL, 'Mother')`,
      ).bind(crypto.randomUUID(), familyId, motherName));
    }
    if (fatherName) {
      statements.push(env.PARISH_DB.prepare(
        `INSERT INTO family_members (id, family_id, full_name, gender, relationship)
         VALUES (?, ?, ?, NULL, 'Father')`,
      ).bind(crypto.randomUUID(), familyId, fatherName));
    }
  } else {
    for (const member of familyMembers) {
      statements.push(env.PARISH_DB.prepare(
        `INSERT INTO family_members (id, family_id, full_name, gender, relationship)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), familyId, member.name, member.gender, member.role));
    }
  }

  for (const sacrament of sacramentsReceived) {
    const certificate = certificatesWithUrls.find((item) => item.sacrament === sacrament);
    statements.push(env.PARISH_DB.prepare(
      `INSERT INTO parishioner_sacraments
        (parishioner_id, sacrament, certificate_media_id, certificate_url)
       VALUES (?, ?, ?, ?)`,
    ).bind(registrationId, sacrament, certificate?.mediaId ?? null, certificate?.url ?? null));
  }
  for (const society of societies) {
    statements.push(env.PARISH_DB.prepare(
      "INSERT INTO parishioner_societies (parishioner_id, society_name) VALUES (?, ?)",
    ).bind(registrationId, society));
  }

  const results = await env.PARISH_DB.batch(statements);
  if (results.some((result) => !result.success)) {
    throw new Error("D1 failed to save the parishioner and family registration");
  }

  return jsonResponse(
    { registrationId, familyId, message: "Parishioner registration submitted successfully" },
    201,
  );
}
