import { ApiError } from "../../../utils/api-error";

interface ProductForVariantValidation {
  name: string;

  attributeValues: {
    attributeValue: {
      id: string;
      attributeId: string;
    };
  }[];

  productVariants: {
    id: string;
    attributeValues: {
      attributeValueId: string;
    }[];
  }[];
}

export function validateOrderProductVariant(
  product: ProductForVariantValidation,
  selectedAttributes?: Record<string, unknown>,
  requestedVariantId?: string,
): string | undefined {
  const selections = selectedAttributes || {};

  const variantId = requestedVariantId?.trim() || undefined;

  const variants = product.productVariants;

  const allowedValues = new Map(
    product.attributeValues.map(({ attributeValue }) => [
      attributeValue.id,
      attributeValue.attributeId,
    ]),
  );

  // Pastikan value berasal dari atribut
  // dan produk yang sesuai.
  for (const [attributeId, valueId] of Object.entries(selections)) {
    if (
      typeof valueId !== "string" ||
      allowedValues.get(valueId) !== attributeId
    ) {
      throw new ApiError(
        `Invalid attribute selection for product: ${product.name}`,
        400,
      );
    }
  }

  if (variantId && !variants.some((variant) => variant.id === variantId)) {
    throw new ApiError(`Invalid variant for product: ${product.name}`, 400);
  }

  const variantValueIds = new Set(
    variants.flatMap((variant) =>
      variant.attributeValues.map((value) => value.attributeValueId),
    ),
  );

  const physicalAttributeIds = new Set(
    product.attributeValues
      .filter(({ attributeValue }) => variantValueIds.has(attributeValue.id))
      .map(({ attributeValue }) => attributeValue.attributeId),
  );

  const selectedPhysicalValues = Object.entries(selections)
    .filter(([attributeId]) => physicalAttributeIds.has(attributeId))
    .map(([, valueId]) => valueId);

  // Pertahankan kompatibilitas manual order lama
  // yang tidak mengirim pilihan atribut fisik.
  // Form Admin baru tetap mewajibkan pemilihan
  // varian jika produk memiliki variant matrix.
  if (selectedPhysicalValues.length === 0) {
    return variantId;
  }

  if (selectedPhysicalValues.length !== physicalAttributeIds.size) {
    throw new ApiError(
      `Incomplete variant selection for product: ${product.name}`,
      400,
    );
  }

  const matchingVariants = variants.filter((variant) => {
    const values = new Set(
      variant.attributeValues.map((value) => value.attributeValueId),
    );

    return (
      values.size === selectedPhysicalValues.length &&
      selectedPhysicalValues.every((valueId) => values.has(valueId as string))
    );
  });

  if (matchingVariants.length !== 1) {
    throw new ApiError(
      `Invalid or ambiguous variant combination for product: ${product.name}`,
      400,
    );
  }

  const matchedVariant = matchingVariants[0];

  if (variantId && variantId !== matchedVariant.id) {
    throw new ApiError(
      `Variant does not match selected attributes for product: ${product.name}`,
      400,
    );
  }

  return matchedVariant.id;
}
