
import { NextResponse } from "next/server";
import { uploadToBlob } from "@/lib/blob";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { extractText, getDocumentProxy } from "unpdf";

export async function POST(request: Request) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const formData = await request.formData();

    const name = formData.get("name") as string;
    const content = formData.get("content") as string;
    const clerkOrgId = formData.get("organizationId") as string;
    const file = formData.get("file") as File;

    console.log("🔍 API Input:", {
      name,
      clerkOrgId,
      file: file?.name,
      fileSize: file?.size,
      fileType: file?.type,
    });

    if (!name || !clerkOrgId) {
      return NextResponse.json(
        { error: "Name and organization ID are required" },
        { status: 400 },
      );
    }

    // 1. Get organization from database using Clerk ID
    const organization = await prisma.organization.findUnique({
      where: { clerkOrgId: clerkOrgId },
    });

    console.log("🔍 Found organization:", {
      found: !!organization,
      clerkId: clerkOrgId,
      dbId: organization?.id,
      name: organization?.name,
    });

    if (!organization) {
      return NextResponse.json(
        { error: `Organization not found for Clerk ID: ${clerkOrgId}` },
        { status: 404 },
      );
    }

    // 2. Get user and verify organization membership
    const user = await prisma.user.findUnique({
      where: { clerkUserId: userId },
      include: {
        memberships: {
          where: { organizationId: organization.id },
          include: {
            organization: true,
          },
        },
      },
    });

    console.log("🔍 User and memberships:", {
      userFound: !!user,
      userId: user?.id,
      email: user?.email,
      membershipsCount: user?.memberships?.length,
      membershipOrgIds: user?.memberships?.map((m) => m.organizationId),
    });

    if (!user || user.memberships.length === 0) {
      return NextResponse.json(
        {
          error: "You do not have access to this organization",
          details: `User ${userId} is not a member of ${organization.name}`,
        },
        { status: 403 },
      );
    }

    let fileUrl = null;
    let fileSize = null;
    let fileType = null;
    let extractedContent = content;

    // 3. Process uploaded file
    if (file && file.size > 0) {
      fileSize = file.size;
      fileType = file.type;

      // ---------------------------------------------------------
      // PDF TEXT EXTRACTION
      // ---------------------------------------------------------
    if (!extractedContent && file.type === "application/pdf") {
  console.log("📄 PDF detected. Extracting text...");

  try {
    const buffer = new Uint8Array(await file.arrayBuffer());

    const pdf = await getDocumentProxy(buffer);

    const result = await extractText(pdf, {
      mergePages: true,
    });

    extractedContent = result.text;

    console.log("✅ PDF text extracted:", {
      pages: result.totalPages,
      characters: extractedContent.length,
      preview: extractedContent.slice(0, 200),
    });
  } catch (pdfError) {
    console.error("❌ PDF extraction failed:", pdfError);

    return NextResponse.json(
      {
        error: "Failed to extract text from PDF",
        details:
          process.env.NODE_ENV === "development"
            ? pdfError instanceof Error
              ? pdfError.message
              : String(pdfError)
            : undefined,
      },
      { status: 400 },
    );
  }
}

      // ---------------------------------------------------------
      // TEXT FILE EXTRACTION
      // ---------------------------------------------------------
      if (!extractedContent && file.type.includes("text")) {
        extractedContent = await file.text();

        console.log("✅ Text file content extracted:", {
          characters: extractedContent.length,
          preview: extractedContent.slice(0, 200),
        });
      }

      // ---------------------------------------------------------
      // UPLOAD ORIGINAL FILE TO VERCEL BLOB
      // ---------------------------------------------------------
      const blob = await uploadToBlob(file, clerkOrgId, userId);

      fileUrl = blob.url;

      console.log("✅ File uploaded:", {
        fileUrl,
        fileSize,
        fileType,
      });
    }

    // Make sure we actually extracted something
    console.log("📝 Extracted content status:", {
      hasContent: !!extractedContent,
      contentLength: extractedContent?.length ?? 0,
      contentPreview: extractedContent
        ? extractedContent.slice(0, 300)
        : "NO CONTENT",
    });

    // 4. Create document in database
    console.log("📝 Creating document with:", {
      name,
      organizationId: organization.id,
      userId: user.id,
      contentLength: extractedContent?.length ?? 0,
    });

    const document = await prisma.document.create({
      data: {
        name,
        content: extractedContent || null,
        fileUrl,
        fileSize: fileSize || 0,
        fileType: fileType || "unknown",
        organizationId: organization.id,
        userId: user.id,
        aiKeywords: [],
      },
      include: {
        user: {
          select: {
            name: true,
            email: true,
          },
        },
        organization: {
          select: {
            name: true,
            clerkOrgId: true,
          },
        },
      },
    });

    console.log("✅ Document created successfully:", {
      id: document.id,
      name: document.name,
      contentLength: document.content?.length ?? 0,
    });

    return NextResponse.json({
      success: true,
      message: "Document uploaded successfully",
      document: {
        id: document.id,
        name: document.name,
        fileUrl: document.fileUrl,
        organization: document.organization.name,
        clerkOrgId: document.organization.clerkOrgId,
        uploadedBy: document.user.name,
      },
    });
  } catch (error: any) {
    console.error("Document upload error:", error);

    return NextResponse.json(
      {
        error: error.message || "Failed to upload document",
        details:
          process.env.NODE_ENV === "development" ? error.stack : undefined,
      },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const clerkOrgId = searchParams.get("organizationId");

    if (!clerkOrgId) {
      return NextResponse.json(
        { error: "Organization ID is required" },
        { status: 400 },
      );
    }

    // Get organization from database
    const organization = await prisma.organization.findUnique({
      where: { clerkOrgId: clerkOrgId },
    });

    if (!organization) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 },
      );
    }

    // Verify user has access to organization
    const user = await prisma.user.findUnique({
      where: { clerkUserId: userId },
      include: {
        memberships: {
          where: { organizationId: organization.id },
          include: {
            organization: true,
          },
        },
      },
    });

    console.log("User", user);

    if (!user || user.memberships.length === 0) {
      return NextResponse.json(
        { error: "You do not have access to this organization" },
        { status: 403 },
      );
    }

    // Get documents for organization
    const documents = await prisma.document.findMany({
      where: { organizationId: organization.id },
      include: {
        user: {
          select: {
            name: true,
            email: true,
          },
        },
        organization: {
          select: {
            name: true,
            clerkOrgId: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({
      documents,
      metadata: {
        organization: organization.name,
        clerkOrgId: organization.clerkOrgId,
        documentCount: documents.length,
      },
    });
  } catch (error: any) {
    console.error("Get documents error:", error);

    return NextResponse.json(
      { error: error.message || "Failed to get documents" },
      { status: 500 },
    );
  }
}

