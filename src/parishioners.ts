import {
  HttpError,
  jsonResponse,
  MAX_PAGE_SIZE,
  normalizePhone,
  parsePageParameter,
  readJsonObject,
  requiredText,
} from "./http.js";
import { verifyTurnstile } from "./turnstile.js";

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

function normalizedName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

type FamilyRow = {
  id: string;
  family_name: string;
};

type FamilySearchRow = {
  family_id: string;
  member_name: string | null;
};

type ExistingFamilyMemberRow = {
  id: string;
  family_id: string;
  full_name: string;
  relationship: string;
  parishioner_id: string | null;
};

function parseSelectedFamilyMembers(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 200) {
    throw new HttpError(400, "Selected family members are invalid");
  }
  return value.map((name, index) => requiredText(name, `Selected family member ${index + 1}`, 120));
}

async function findSelectedFamilyId(
  env: Env,
  familyName: string,
  selectedMemberNames: string[],
): Promise<string> {
  const result = await env.PARISH_DB.prepare(
    `SELECT families.id AS family_id, family_members.full_name AS member_name
     FROM families
     LEFT JOIN family_members ON family_members.family_id = families.id
     WHERE families.id IN (
       SELECT id FROM families
       WHERE family_name = ? COLLATE NOCASE
       ORDER BY created_at DESC
       LIMIT 20
     )
     ORDER BY families.created_at DESC, family_members.full_name COLLATE NOCASE`,
  ).bind(familyName).all<FamilySearchRow>();

  const membersByFamily = new Map<string, string[]>();
  for (const row of result.results) {
    const members = membersByFamily.get(row.family_id) ?? [];
    if (row.member_name !== null) members.push(row.member_name);
    membersByFamily.set(row.family_id, members);
  }

  const normalizedSelectedNames = selectedMemberNames.map(normalizedName).sort();
  for (const [familyId, members] of membersByFamily) {
    const normalizedNames = members.map(normalizedName).sort();
    if (
      normalizedNames.length === normalizedSelectedNames.length
      && normalizedNames.every((name, index) => name === normalizedSelectedNames[index])
    ) {
      return familyId;
    }
  }
  throw new HttpError(400, "The selected family could not be matched. Search again and select it.");
}

export async function handlePublicFamilySearch(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const familyName = requiredText(body.familyName, "Family name", 120);
  const familyRows = await env.PARISH_DB.prepare(
    "SELECT id, family_name FROM families WHERE family_name = ? COLLATE NOCASE ORDER BY created_at DESC LIMIT 20",
  ).bind(familyName).all<FamilyRow>();
  if (familyRows.results.length === 0) return jsonResponse({ families: [] });

  const familyIds = familyRows.results.map((family) => family.id);
  const placeholders = familyIds.map(() => "?").join(", ");
  const memberRows = await env.PARISH_DB.prepare(
    `SELECT family_id, full_name
     FROM family_members
     WHERE family_id IN (${placeholders})
     ORDER BY full_name COLLATE NOCASE`,
  ).bind(...familyIds).all<{ family_id: string; full_name: string }>();
  const membersByFamily = new Map<string, { name: string }[]>();
  for (const member of memberRows.results) {
    const members = membersByFamily.get(member.family_id) ?? [];
    members.push({ name: member.full_name });
    membersByFamily.set(member.family_id, members);
  }

  return jsonResponse({
    families: familyRows.results.map((family) => ({
      familyName: family.family_name,
      members: membersByFamily.get(family.id) ?? [],
    })),
  });
}

export async function handleAdminFamilyCount(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
  const result = await env.PARISH_DB.prepare(
    "SELECT COUNT(*) AS total FROM families",
  ).first<{ total: number }>();
  if (!result) throw new Error("D1 did not return the family count");
  return jsonResponse({ total: result.total });
}

export async function handleAdminFamilies(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
  const url = new URL(request.url);
  const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
  const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
  const [familyRows, count] = await Promise.all([
    env.PARISH_DB.prepare(
      "SELECT id, family_name, created_at FROM families ORDER BY created_at DESC LIMIT ? OFFSET ?",
    ).bind(limit, offset).all<{
      id: string;
      family_name: string;
      created_at: string;
    }>(),
    env.PARISH_DB.prepare(
      "SELECT COUNT(*) AS total FROM families",
    ).first<{ total: number }>(),
  ]);
  if (!count) throw new Error("D1 did not return the family count");

  const familyIds = familyRows.results.map((family) => family.id);
  const membersByFamily = new Map<string, { name: string; relationship: string }[]>();
  if (familyIds.length > 0) {
    const placeholders = familyIds.map(() => "?").join(", ");
    const memberRows = await env.PARISH_DB.prepare(
      `SELECT family_id, full_name, relationship
       FROM family_members
       WHERE family_id IN (${placeholders})
       ORDER BY full_name COLLATE NOCASE`,
    ).bind(...familyIds).all<{
      family_id: string;
      full_name: string;
      relationship: string;
    }>();
    for (const member of memberRows.results) {
      const members = membersByFamily.get(member.family_id) ?? [];
      members.push({ name: member.full_name, relationship: member.relationship });
      membersByFamily.set(member.family_id, members);
    }
  }

  return jsonResponse({
    families: familyRows.results.map((family) => ({
      id: family.id,
      familyName: family.family_name,
      createdAt: family.created_at,
      members: membersByFamily.get(family.id) ?? [],
    })),
    total: count.total,
    limit,
    offset,
  });
}

export async function handlePublicParishionerRegistration(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");

  const body = await readJsonObject(request);
  if (body.checkPhoneOnly === true) {
    const phone = normalizePhone(body.phone);
    const existing = await env.PARISH_DB.prepare(
      "SELECT id FROM parishioner_registrations WHERE phone = ? LIMIT 1",
    ).bind(phone).first<{ id: string }>();
    if (existing) throw new HttpError(409, "This phone number is already taken");
    return new Response(null, { status: 204 });
  }

  await verifyTurnstile(request, env, body["cf-turnstile-response"], "signup");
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
  const selectedFamilyMembers = parseSelectedFamilyMembers(body.selectedFamilyMembers);
  const selectedFamilyId = selectedFamilyMembers === null
    ? null
    : await findSelectedFamilyId(env, familyName, selectedFamilyMembers);
  const roleInFamily = optionalText(body.roleInFamily, "Role in family", 80);
  const motherName = optionalText(body.motherName, "Mother's name", 120);
  const fatherName = optionalText(body.fatherName, "Father's name", 120);
  const familyMembers = parseFamilyMembers(body.familyMembers);

  if (maritalStatus === "Married") {
    if (!roleInFamily) throw new HttpError(400, "Role or position in the family is required");
    if (!selectedFamilyId && familyMembers.length === 0) throw new HttpError(400, "Add at least one family member");
  } else {
    if (!selectedFamilyId && !motherName && !fatherName) throw new HttpError(400, "Enter at least one parent's name");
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

  const existingPhone = await env.PARISH_DB.prepare(
    "SELECT id FROM parishioner_registrations WHERE phone = ? LIMIT 1",
  ).bind(phone).first<{ id: string }>();
  if (existingPhone) throw new HttpError(409, "This phone number is already taken");

  let familyId: string = crypto.randomUUID();
  let existingFamilyMembers: ExistingFamilyMemberRow[] = [];
  if (selectedFamilyId) {
    const existingFamily = await env.PARISH_DB.prepare(
      "SELECT id FROM families WHERE id = ? AND family_name = ? COLLATE NOCASE",
    ).bind(selectedFamilyId, familyName).first<{ id: string }>();
    if (!existingFamily) throw new HttpError(400, "The selected family does not match the family name");
    familyId = existingFamily.id;
    const members = await env.PARISH_DB.prepare(
      "SELECT id, family_id, full_name, relationship, parishioner_id FROM family_members WHERE family_id = ?",
    ).bind(familyId).all<ExistingFamilyMemberRow>();
    existingFamilyMembers = members.results;
  }
  const existingMemberByName = new Map(
    existingFamilyMembers.map((member) => [normalizedName(member.full_name), member]),
  );
  const knownMemberNames = new Set(existingMemberByName.keys());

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

  const registrationId = crypto.randomUUID();
  const registration = {
    familyId,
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

  const statements: D1PreparedStatement[] = [];
  if (!selectedFamilyId) {
    statements.push(env.PARISH_DB.prepare(
      "INSERT INTO families (id, family_name) VALUES (?, ?)",
    ).bind(familyId, familyName));
  }
  statements.push(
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
  );

  const matchingRegistrant = existingMemberByName.get(normalizedName(fullName));
  if (matchingRegistrant) {
    if (!matchingRegistrant.parishioner_id) {
      statements.push(env.PARISH_DB.prepare(
        "UPDATE family_members SET parishioner_id = ?, is_registrant = 1 WHERE id = ? AND parishioner_id IS NULL",
      ).bind(registrationId, matchingRegistrant.id));
    }
  } else {
    knownMemberNames.add(normalizedName(fullName));
    statements.push(env.PARISH_DB.prepare(
      `INSERT INTO family_members (id, family_id, parishioner_id, full_name, relationship, is_registrant)
       VALUES (?, ?, ?, ?, ?, 1)`,
    ).bind(
      crypto.randomUUID(),
      familyId,
      registrationId,
      fullName,
      maritalStatus === "Married" ? roleInFamily : "Registrant",
    ));
  }
  statements.push(
    env.PARISH_DB.prepare(
      "INSERT INTO records (resource, id, payload) VALUES ('parishioners', ?, ?)",
    ).bind(registrationId, JSON.stringify(registration)),
  );

  const addFamilyMember = (name: string, gender: string | null, relationship: string) => {
    const key = normalizedName(name);
    if (knownMemberNames.has(key)) return;
    knownMemberNames.add(key);
    statements.push(env.PARISH_DB.prepare(
      `INSERT INTO family_members (id, family_id, full_name, gender, relationship)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), familyId, name, gender, relationship));
  };

  if (maritalStatus === "Single") {
    if (motherName) addFamilyMember(motherName, null, "Mother");
    if (fatherName) addFamilyMember(fatherName, null, "Father");
  } else {
    for (const member of familyMembers) {
      addFamilyMember(member.name, member.gender, member.role);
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
