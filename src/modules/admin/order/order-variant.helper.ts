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
  requestedVariantId?: string | null,
  options: {
    requireComplete?: boolean;
    allowMultipleExtras?: boolean;
  } = {},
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

  const selectedPhysicalValues: string[] = [];

  for (const [attributeId, rawValue] of Object.entries(selections)) {
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];

    const isPhysical = physicalAttributeIds.has(attributeId);

    if ((isPhysical || !options.allowMultipleExtras) && values.length > 1) {
      throw new ApiError(
        `Multiple values are not allowed for this attribute: ${product.name}`,
        400,
      );
    }

    for (const valueId of values) {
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

    if (isPhysical && values.length === 1) {
      selectedPhysicalValues.push(values[0] as string);
    }
  }

  if (variantId && !variants.some((variant) => variant.id === variantId)) {
    throw new ApiError(`Invalid variant for product: ${product.name}`, 400);
  }

  // Produk tanpa atribut pembentuk varian.
  if (physicalAttributeIds.size === 0) {
    return variantId;
  }

  // Kompatibilitas request Order lama.
  if (!options.requireComplete && selectedPhysicalValues.length === 0) {
    return variantId;
  }

  if (selectedPhysicalValues.length !== physicalAttributeIds.size) {
    throw new ApiError(
      `Incomplete variant selection for product: ${product.name}`,
      400,
    );
  }

  const matches = variants.filter((variant) => {
    const values = new Set(
      variant.attributeValues.map((value) => value.attributeValueId),
    );

    return (
      values.size === selectedPhysicalValues.length &&
      selectedPhysicalValues.every((id) => values.has(id))
    );
  });

  if (matches.length !== 1) {
    throw new ApiError(
      `Invalid or ambiguous variant combination for product: ${product.name}`,
      400,
    );
  }

  const matchedVariant = matches[0];

  if (variantId && variantId !== matchedVariant.id) {
    throw new ApiError(
      `Variant does not match selected attributes for product: ${product.name}`,
      400,
    );
  }

  return matchedVariant.id;
}
