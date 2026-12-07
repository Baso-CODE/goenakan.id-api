// Public source allowlist copied from ML3; independent of the CLI entry point.
type Field = { url: string; id?: string; alt?: string; html?: boolean };
type Source = { model: string; where?: object; fields: Field[] };
// Deliberate allowlist; never enumerate the entire Cloudinary account.
export const PUBLIC_IMPORT_SOURCES: Source[] = [
  {model:"product",where:{isActive:true},fields:[{url:"description",html:true},{url:"description_en",html:true}]},
  {model:"productVariant",where:{product:{isActive:true}},fields:[{url:"description",html:true}]},
  {model:"bestPriceGuarantee",where:{isActive:true},fields:[{url:"contentId",html:true},{url:"contentEn",html:true}]},
  {model:"policy",where:{isActive:true},fields:[{url:"contentId",html:true},{url:"contentEn",html:true}]},
  {model:"faq",where:{isActive:true},fields:[{url:"answerId",html:true}]},
  {model:"productImage",where:{product:{isActive:true}},fields:[{url:"url",id:"publicId",alt:"altText"}]},
  {model:"productVariantImage",where:{variant:{product:{isActive:true}}},fields:[{url:"url",id:"publicId",alt:"altText"}]},
  {model:"productCategory",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  {model:"productSEO",where:{product:{isActive:true}},fields:[{url:"ogImage"}]},
  {model:"article",where:{published:true},fields:[{url:"coverImage",id:"coverImageId",alt:"coverImageAlt"},{url:"coverImageMobile",id:"coverImageMobileId",alt:"coverImageAlt"},{url:"content_id",html:true},{url:"content_en",html:true}]},
  {model:"articleSEO",where:{article:{published:true}},fields:[{url:"ogImage"}]},
  {model:"heroSlide",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId",alt:"altTextId"},{url:"imageMobileUrl",id:"imageMobilePublicId",alt:"altTextId"},{url:"imageTabletUrl",id:"imageTabletPublicId",alt:"altTextId"}]},
  {model:"popupBanner",where:{isActive:true},fields:[{url:"desktopImageUrl",id:"desktopImagePublicId",alt:"altText"},{url:"mobileImageUrl",id:"mobileImagePublicId",alt:"altText"}]},
  {model:"heroBannerProduct",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId"}]},
  {model:"clientLogo",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId",alt:"altText"}]},
  {model:"brandClient",where:{isActive:true},fields:[{url:"logo",id:"logoId"}]},
  {model:"portfolio",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  {model:"eventCategory",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  // SuccessStory has no publish flag. Inspect each candidate before approving.
  {model:"successStory",fields:[{url:"heroImageUrl",id:"heroImagePublicId"},{url:"media1Url",id:"media1PublicId"},{url:"media2Url",id:"media2PublicId"},{url:"sideContentHtmlId",html:true},{url:"sideContentHtmlEn",html:true},{url:"mainContentHtmlId",html:true},{url:"mainContentHtmlEn",html:true}]},
];
