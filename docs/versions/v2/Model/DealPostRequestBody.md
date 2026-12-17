# # DealPostRequestBody

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**title** | **string** | The title of the deal |
**owner_id** | **int** | The ID of the user who owns the deal | [optional]
**person_id** | **int** | The ID of the person linked to the deal | [optional]
**org_id** | **int** | The ID of the organization linked to the deal | [optional]
**pipeline_id** | **int** | The ID of the pipeline associated with the deal | [optional]
**stage_id** | **int** | The ID of the deal stage | [optional]
**value** | **float** | The value of the deal | [optional]
**currency** | **string** | The currency associated with the deal | [optional]
**is_archived** | **bool** | Whether the deal is archived or not | [optional]
**archive_time** | **string** | The optional date and time of archiving the deal. In RFC3339 format without fractional seconds, e.g. 2025-01-01T10:20:00Z. If omitted and &#x60;is_archived&#x60; is true, it will be set to the current date and time. | [optional]
**status** | **string** | The status of the deal | [optional]
**probability** | **int** | The success probability percentage of the deal | [optional]
**lost_reason** | **string** | The reason for losing the deal. Can only be set if deal status is lost. | [optional]
**visible_to** | **int** | The visibility of the deal | [optional]
**close_time** | **string** | The date and time of closing the deal. Can only be set if deal status is won or lost. In RFC3339 format without fractional seconds, e.g. 2025-01-01T10:20:00Z. | [optional]
**won_time** | **string** | The date and time of changing the deal status as won. Can only be set if deal status is won. In RFC3339 format without fractional seconds, e.g. 2025-01-01T10:20:00Z. | [optional]
**lost_time** | **string** | The date and time of changing the deal status as lost. Can only be set if deal status is lost. In RFC3339 format without fractional seconds, e.g. 2025-01-01T10:20:00Z. | [optional]
**expected_close_date** | **\DateTime** | The expected close date of the deal | [optional]
**label_ids** | **int[]** | The IDs of labels assigned to the deal | [optional]
**channel** | **int** | The ID of Marketing channel this deal was created from. Provided value must be one of the channels configured for your company. You can fetch allowed values with &lt;a href&#x3D;\&quot;https://developers.pipedrive.com/docs/api/v1/DealFields#getDealField\&quot; target&#x3D;\&quot;_blank\&quot; rel&#x3D;\&quot;noopener noreferrer\&quot;&gt;GET /v1/dealFields&lt;/a&gt;. | [optional]
**channel_id** | **string** | The optional ID to further distinguish the Marketing channel. | [optional]
**origin_id** | **string** | The optional ID to further distinguish the origin of the deal - e.g. Which API integration created this deal. If omitted, &#x60;origin_id&#x60; will be set to null. | [optional]
**custom_fields** | **array<string,object>** | An object where each key represents a custom field. All custom fields are referenced as randomly generated 40-character hashes. To clear a custom field value, set it to &#x60;null&#x60;. For multi-option fields (field type &#x60;set&#x60;), use &#x60;null&#x60; to clear the selection — sending an empty array &#x60;[]&#x60; is not supported and will result in a validation error. | [optional]

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
